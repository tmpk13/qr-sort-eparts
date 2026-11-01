"""The phone app's plain-Java side on the desktop JVM: the api the page sees, against a fake printer,
and labels fitted the way bridge.py fits them."""
import importlib.util
import json
import random
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "android"
JAR = APP / "build/deps/xz.jar"
GEN = APP / "build/gen/qrsort/app"
SOURCES = [GEN / "Raster.java", GEN / "BtPrinter.java", APP / "src/qrsort/app/Api.java",
           APP / "src/qrsort/app/Labels.java", APP / "test/qrsort/app/AppCheck.java"]

pytestmark = pytest.mark.skipif(
    not (shutil.which("javac") and JAR.exists() and GEN.exists()),
    reason="needs javac and android/build.sh deps")

spec = importlib.util.spec_from_file_location("bridge", ROOT / "bridge.py")
assert spec and spec.loader
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


@pytest.fixture(scope="module")
def java(tmp_path_factory):
    out = tmp_path_factory.mktemp("classes")
    subprocess.run(["javac", "--release", "8", "-Xlint:-options", "-d", str(out), "-cp", str(JAR),
                    *map(str, SOURCES)], check=True)

    def run(*args):
        r = subprocess.run(["java", "-Djava.awt.headless=true", "-cp", f"{out}:{JAR}",
                            "qrsort.app.AppCheck", *map(str, args)],
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr
        return r.stdout.splitlines()
    return run


def label(w, h, seed=0):
    """Black and white like the page's labels: a frame, a QR-like block of cells and bars."""
    img = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, w - 1, h - 1], outline=0, width=2)
    rnd = random.Random(seed)
    cell = max(2, min(w, h) // 30)
    for y in range(4, min(h, w) // 2, cell):
        for x in range(4, min(h, w) // 2, cell):
            if rnd.random() < 0.5:
                d.rectangle([x, y, x + cell - 1, y + cell - 1], fill=0)
    for y in range(h // 2, h - 6, 7):
        d.rectangle([w // 2, y, w - 6 - rnd.randrange(w // 4), y + 3], fill=0)
    return img


def save(img, path):
    img.save(path)
    return path


def dots(img: Image.Image) -> tuple[list[int], tuple[int, int]]:
    """Burned dots as 1, and the size."""
    return [1 if v == 0 else 0 for v in img.convert("L").tobytes()], img.size


def pbm(path) -> tuple[list[int], tuple[int, int]]:
    return dots(Image.open(path))


def bridge_dots(png: Path, w_mm, h_mm) -> tuple[list[int], tuple[int, int]]:
    return dots(bridge.to_label(png.read_bytes(), w_mm, h_mm))


@pytest.mark.parametrize("size", [(320, 240), (200, 100), (201, 99), (384, 400), (1, 1)])
def test_fit_matches_bridge_when_it_fits(java, tmp_path, size):
    png = save(label(*size), tmp_path / "in.png")
    w_mm, h_mm = (48, 50) if size[0] > 320 else (40, 30)
    java("fit", png, w_mm * 8, h_mm * 8, tmp_path / "out.pbm")
    assert pbm(tmp_path / "out.pbm") == bridge_dots(png, w_mm, h_mm)


@pytest.mark.parametrize("size", [(640, 480), (500, 100), (100, 500), (321, 240)])
def test_fit_shrinks_as_the_bridge_does(java, tmp_path, size):
    """Pillow resamples bicubic and dithers; this averages and thresholds. Same size and place,
    nearly the same dots on a label of large shapes."""
    img = Image.new("L", size, 255)
    ImageDraw.Draw(img).rectangle([size[0] // 8, size[1] // 8, size[0] * 5 // 8, size[1] * 7 // 8], fill=0)
    png = save(img, tmp_path / "in.png")
    java("fit", png, 320, 240, tmp_path / "out.pbm")
    (got, got_size), (want, want_size) = pbm(tmp_path / "out.pbm"), bridge_dots(png, 40, 30)
    assert got_size == want_size == (320, 240)
    differ = sum(a != b for a, b in zip(got, want))
    assert differ <= 0.01 * len(want), differ


@pytest.mark.parametrize("w,h,bw,bh", [(640, 480, 320, 240), (500, 100, 320, 240), (100, 500, 320, 240),
                                       (321, 240, 320, 240), (1000, 3, 320, 240), (3, 1000, 320, 240),
                                       (333, 777, 384, 240), (999, 998, 320, 240)])
def test_fit_size_is_pillows_thumbnail_size(java, w, h, bw, bh):
    img = Image.new("L", (w, h))
    img.thumbnail((bw, bh))
    assert java("size", w, h, bw, bh) == [f"{img.width} {img.height}"]


def test_transparent_counts_as_white(java, tmp_path):
    img = Image.new("RGBA", (320, 240), (0, 0, 0, 0))
    ImageDraw.Draw(img).rectangle([10, 10, 19, 19], fill=(0, 0, 0, 255))
    java("fit", save(img, tmp_path / "in.png"), 320, 240, tmp_path / "out.pbm")
    burned, _ = pbm(tmp_path / "out.pbm")
    assert sum(burned) == 100


def api(java, tmp_path, *requests, label=None, fail=None):
    opts = (["--label", label] if label else []) + (["--fail", fail] if fail else [])
    return java("api", *opts, "--out", tmp_path, *requests)


def reply(line):
    status, body = line.split(" ", 1)
    return int(status), json.loads(body)


def test_printer_info_like_the_bridge(java, tmp_path):
    lines = api(java, tmp_path, "GET:printer", label="50x20")
    assert lines[:2] == ["open", "close"]
    assert reply(lines[2]) == (200, {"ok": True, "transport": "bluetooth", "label_mm": [48, 20],
                                     "buf_full": False, "busy": False, "printing": False})
    assert reply(api(java, tmp_path, "GET:printer", label="0x0")[2])[1]["label_mm"] == [40, 30]


def test_print_a_staged_label(java, tmp_path):
    png = save(label(320, 240, seed=3), tmp_path / "in.png")
    lines = api(java, tmp_path, f"stage:{png}", "POST:print?density=7&label=$", "POST:print?label=$")
    assert lines[:3] == ["token 1", "open", f"print 7 {tmp_path / 'print1.pbm'}"]
    assert lines[3:5] == ["close", '200 {"ok":true,"label_mm":[40,30]}']
    assert pbm(tmp_path / "print1.pbm") == bridge_dots(png, 40, 30)
    # A token prints once.
    assert reply(lines[5]) == (400, {"ok": False, "error": "no label staged under that token"})


def test_label_fitted_to_the_loaded_label(java, tmp_path):
    png = save(label(320, 240), tmp_path / "in.png")
    lines = api(java, tmp_path, f"stage:{png}", "POST:print?label=$", label="30x20")
    assert reply(lines[4]) == (200, {"ok": True, "label_mm": [30, 20]})
    assert pbm(tmp_path / "print1.pbm")[1] == (240, 160)


@pytest.mark.parametrize("query,density", [("density=99", 15), ("density=-3", 0), ("density=abc", 4),
                                           ("", 4), ("density=%2012", 12)])
def test_density_clamped_like_the_bridge(java, tmp_path, query, density):
    png = save(label(320, 240), tmp_path / "in.png")
    lines = api(java, tmp_path, f"stage:{png}", f"POST:print?{query}&label=$")
    assert lines[2].startswith(f"print {density} ")


def test_printer_errors_reach_the_page_and_the_link_closes(java, tmp_path):
    png = save(label(320, 240), tmp_path / "in.png")
    msg = 'cover open "lid"\\\n'
    lines = api(java, tmp_path, "GET:printer", f"stage:{png}", "POST:print?label=$", fail=msg)
    assert lines == ["open", "close", lines[2], "token 1", "open", "close", lines[6]]
    assert reply(lines[2]) == reply(lines[6]) == (503, {"ok": False, "error": msg})


def test_no_led_on_a_phone_and_unknown_routes(java, tmp_path):
    lines = api(java, tmp_path, "GET:led", "POST:led", "GET:print", "POST:printer", "GET:nothing")
    assert reply(lines[0]) == (200, {"ok": True, "attached": False, "port": None})
    assert reply(lines[1]) == (200, {"ok": True, "attached": False})
    assert [reply(x)[0] for x in lines[2:]] == [404, 404, 404]


def test_old_staged_labels_are_dropped(java, tmp_path):
    png = save(label(40, 30), tmp_path / "in.png")
    lines = api(java, tmp_path, *[f"stage:{png}"] * 9, "POST:print?label=1", "POST:print?label=2")
    assert reply(lines[9])[0] == 400  # the first of nine, beyond the eight kept
    assert lines[10] == "open"
