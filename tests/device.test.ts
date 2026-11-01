// The installed Android app on the phone or emulator adb sees, checked from inside its WebView over
// the DevTools protocol. Runs with DEVICE=1 only (mise run apk-check). Writes no records; prints a
// label only with PRINT=1 and a printer that answers.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { prepareZXingModule, writeBarcode } from "zxing-wasm/full";

const enabled = process.env.DEVICE === "1";
const APP = "qrsort.app";
const PORT = 9333;
const dist = new URL("../dist/", import.meta.url).pathname;

function adb(...args: string[]): string {
    const r = Bun.spawnSync(["adb", ...args]);
    return r.stdout.toString().trim();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The activity in front, as the window manager reports it. */
function front(): string {
    const lines = adb("shell", "dumpsys", "activity", "activities").split("\n");
    return lines.find((l) => /topResumedActivity|mResumedActivity/.test(l)) ?? "";
}

/** Just enough of the DevTools protocol to run code in one page. Playwright's connectOverCDP
 *  hung on an older WebView (109); plain Runtime.evaluate works on any. */
class Page {
    private next = 0;
    private waiting = new Map<number, (reply: { result?: unknown; error?: { message: string } }) => void>();

    private constructor(private ws: WebSocket) {
        ws.onmessage = (e) => {
            const msg = JSON.parse(String(e.data));
            this.waiting.get(msg.id)?.(msg);
            this.waiting.delete(msg.id);
        };
    }

    static async open(url: string): Promise<Page> {
        const ws = new WebSocket(url);
        await new Promise((res, rej) => {
            ws.onopen = res;
            ws.onerror = () => rej(new Error(`cannot open ${url}`));
        });
        return new Page(ws);
    }

    private send(method: string, params: object): Promise<{ result?: unknown; error?: { message: string } }> {
        const id = ++this.next;
        this.ws.send(JSON.stringify({ id, method, params }));
        return new Promise((res) => this.waiting.set(id, res));
    }

    /** Runs source (a function's, called with arg, or an expression) and returns its awaited value. */
    async evaluate<T, A = undefined>(fn: string | ((arg: A) => unknown), arg?: A): Promise<T> {
        const expression = typeof fn === "string" ? fn : `(${fn.toString()})(${JSON.stringify(arg ?? null)})`;
        const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        const res = r.result as { result: { value: T }; exceptionDetails?: { exception?: { description?: string }; text: string } };
        if (r.error || res.exceptionDetails) {
            throw new Error(r.error?.message ?? res.exceptionDetails!.exception?.description ?? res.exceptionDetails!.text);
        }
        return res.result.value;
    }

    async waitFor(fn: () => unknown, timeoutMs = 10000): Promise<void> {
        const end = Date.now() + timeoutMs;
        while (!(await this.evaluate(fn))) {
            if (Date.now() > end) {
                throw new Error(`timed out waiting for ${fn.toString()}`);
            }
            await sleep(200);
        }
    }

    close(): void {
        this.ws.close();
    }
}

async function qrPng(text: string): Promise<string> {
    prepareZXingModule({
        overrides: { wasmBinary: await Bun.file("node_modules/zxing-wasm/dist/full/zxing_full.wasm").arrayBuffer() },
    });
    const written = await writeBarcode(text, { format: "QRCode", scale: 6 });
    return Buffer.from(await written.image!.arrayBuffer()).toString("base64");
}

describe.skipIf(!enabled)("the app on a device", () => {
    let page: Page;

    beforeAll(async () => {
        for (const p of ["CAMERA", "BLUETOOTH_CONNECT", "BLUETOOTH_SCAN"]) {
            adb("shell", "pm", "grant", APP, `android.permission.${p}`); // the last two exist on 12+
        }
        adb("shell", "am", "force-stop", APP);
        adb("shell", "am", "start", "-W", "-n", `${APP}/.MainActivity`);
        let socket = "";
        for (let i = 0; i < 40 && !socket; i++) {
            const pid = adb("shell", "pidof", APP);
            socket = pid && adb("shell", "cat", "/proc/net/unix").includes(`webview_devtools_remote_${pid}`)
                ? `webview_devtools_remote_${pid}` : "";
            if (!socket) {
                await sleep(250);
            }
        }
        expect(socket).not.toBe("");
        adb("forward", `tcp:${PORT}`, `localabstract:${socket}`);
        let target: { url: string; webSocketDebuggerUrl: string } | undefined;
        for (let i = 0; i < 40 && !target; i++) {
            const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).catch(() => []);
            target = list.find((t: { url: string }) => t.url.startsWith("https://appassets.androidplatform.net/"));
            if (!target) {
                await sleep(250);
            }
        }
        expect(target).toBeDefined();
        page = await Page.open(target!.webSocketDebuggerUrl);
        await page.waitFor(() => (document.getElementById("app")?.children.length ?? 0) > 0);
    }, 30000);

    afterAll(async () => {
        page?.close();
        adb("forward", "--remove", `tcp:${PORT}`);
    });

    test("the page comes from the APK, with the app's bridge on it", async () => {
        expect(await page.evaluate(() => [document.title, typeof (window as { QrSortNative?: object }).QrSortNative]))
            .toEqual(["qr-sort", "object"]);
        await page.evaluate(() => [...document.querySelectorAll("button")]
            .find((b) => b.textContent?.trim() === "Settings")?.click());
        await page.waitFor(() => document.body.innerText.includes("This phone prints over Bluetooth"));
    }, 15000);

    test("the barcode decoder runs in its worker, wasm and all", async () => {
        const png = await qrPng("qrsort:box:7");
        const texts = await page.evaluate(async (b64) => {
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const w = new Worker("/decode.worker.js", { type: "module" });
            try {
                const reply = await new Promise<{ results: { text: string }[] }>((resolve, reject) => {
                    w.onmessage = (e) => resolve(e.data);
                    w.onerror = (e) => reject(new Error(`worker: ${e.message}`));
                    setTimeout(() => reject(new Error("no reply from the worker")), 30000);
                    w.postMessage({ id: 1, blob: new Blob([bytes], { type: "image/png" }), formats: ["QRCode"], close: true });
                });
                return reply.results.map((r) => r.text);
            } finally {
                w.terminate();
            }
        }, png);
        expect(texts).toEqual(["qrsort:box:7"]);
    }, 40000);

    test("the text reader loads its worker, engine and language data", async () => {
        const chunk = readdirSync(dist).find((f) => /^chunk-.*\.js$/.test(f)
            && readFileSync(join(dist, f), "utf8").includes("createWorker"));
        expect(chunk).toBeDefined();
        const text = await page.evaluate(async (path) => {
            const mod = await import(path);
            const { createWorker } = mod.default ?? mod;
            const base = new URL("ocr/", location.href).href;
            const w = await createWorker("eng", 1, { workerPath: `${base}worker.min.js`, corePath: base, langPath: base,
                workerBlobURL: false, gzip: true });
            const c = document.createElement("canvas");
            c.width = 640;
            c.height = 160;
            const g = c.getContext("2d")!;
            g.fillStyle = "#fff";
            g.fillRect(0, 0, c.width, c.height);
            g.fillStyle = "#000";
            g.font = "bold 80px sans-serif";
            g.fillText("BAG 42", 40, 115);
            const r = await w.recognize(c);
            await w.terminate();
            return r.data.text as string;
        }, `/${chunk}`);
        expect(text).toContain("BAG 42");
    }, 120000);

    test("the camera opens", async () => {
        const track = await page.evaluate(async () => {
            const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
            const t = s.getVideoTracks();
            const r = [t.length, t[0]?.readyState];
            s.getTracks().forEach((x) => x.stop());
            return r;
        });
        expect(track).toEqual([1, "live"]);
    });

    test("local storage and IndexedDB keep data", async () => {
        const got = await page.evaluate(async () => {
            localStorage.setItem("qr-sort-device-check", "1");
            const ls = localStorage.getItem("qr-sort-device-check");
            localStorage.removeItem("qr-sort-device-check");
            const open = indexedDB.open("qr-sort-device-check", 1);
            open.onupgradeneeded = () => open.result.createObjectStore("s");
            const db = await new Promise<IDBDatabase>((res, rej) => {
                open.onsuccess = () => res(open.result);
                open.onerror = () => rej(open.error);
            });
            const tx = db.transaction("s", "readwrite");
            tx.objectStore("s").put("kept", "k");
            await new Promise((res) => (tx.oncomplete = res));
            const get = db.transaction("s").objectStore("s").get("k");
            const idb = await new Promise((res) => (get.onsuccess = () => res(get.result)));
            db.close();
            indexedDB.deleteDatabase("qr-sort-device-check");
            return [ls, idb];
        });
        expect(got).toEqual(["1", "kept"]);
    });

    test("the api answers on the page's origin, GET and POST", async () => {
        interface Answer {
            status: number;
            type: string;
            body: { ok: boolean; error?: string; [k: string]: unknown };
        }
        const call = (path: string, method = "GET") => page.evaluate<Answer, string[]>(async ([p, m]) => {
            const r = await fetch(p, { method: m });
            return { status: r.status, type: r.headers.get("content-type"), body: await r.json() };
        }, [path, method]);
        expect((await call("/api/led")).body).toEqual({ ok: true, attached: false, port: null });
        const unstaged = await call("/api/print?label=none", "POST");
        expect([unstaged.status, unstaged.body]).toEqual([400, { ok: false, error: "no label staged under that token" }]);

        const printer = await call("/api/printer");
        console.log("printer:", JSON.stringify(printer.body));
        expect(printer.type).toContain("application/json");
        expect(typeof printer.body.ok).toBe("boolean");
        if (printer.body.ok && process.env.PRINT !== "1") {
            return; // a printer answered; printing costs a label, so only with PRINT=1
        }
        const png = await qrPng("qrsort:check");
        const printed = await page.evaluate<Answer & { token: string }, string>(async (b64) => {
            const token = (window as unknown as { QrSortNative: { stage(d: string): string } })
                .QrSortNative.stage(`data:image/png;base64,${b64}`);
            const r = await fetch(`/api/print?density=4&label=${token}`, { method: "POST" });
            return { token, status: r.status, body: await r.json() };
        }, png);
        console.log("print:", JSON.stringify(printed));
        expect(printed.token).toMatch(/^\d+$/);
        if (printer.body.ok) {
            expect([printed.status, printed.body.ok]).toEqual([200, true]);
        } else { // the staged label reached the printer code, which found no printer
            expect([printed.status, typeof printed.body.error]).toEqual([503, "string"]);
        }
    }, 90000);

    test("saving a file opens the system's save dialog", async () => {
        await page.evaluate(() => (window as unknown as { QrSortNative: { saveFile(n: string, m: string, b: string): void } })
            .QrSortNative.saveFile("qr-sort-check.txt", "text/plain", btoa("check")));
        let shown = "";
        for (let i = 0; i < 40 && !/documentsui/i.test(shown); i++) {
            await sleep(250);
            shown = front();
        }
        expect(shown).toMatch(/documentsui/i);
        adb("shell", "input", "keyevent", "KEYCODE_BACK");
        for (let i = 0; i < 40 && !front().includes(APP); i++) {
            await sleep(250);
        }
        expect(front()).toContain(APP);
    }, 30000);
});
