// Editing a photo: turned a quarter at a time and cropped by dragging across it. The result replaces
// the photo, or is read for the count written on it without being kept (a number written sideways
// reads once the photo is turned upright).
import { useEffect, useRef, useState } from "preact/hooks";
import { drawTurned, editedPhoto, rectBetween, tooSmall, turn, turnedSize, turnRect, type Turns } from "../photo.ts";
import type { Region } from "../scanner.ts";
import { Modal, toast } from "../ui.tsx";

/** Longer side of the picture on screen, in canvas pixels; the saved photo keeps full resolution. */
const SHOWN = 1200;

export function PhotoEditor(p: { photo: Blob; onSave: (photo: Blob) => Promise<void>; onClose: () => void;
    onRead?: (photo: Blob) => Promise<void> }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [bmp, setBmp] = useState<ImageBitmap | null>(null);
    const [turns, setTurns] = useState<Turns>(0);
    const [crop, setCrop] = useState<Region | null>(null);
    const [busy, setBusy] = useState(false);
    const drag = useRef<{ x: number; y: number } | null>(null);

    useEffect(() => {
        let live = true;
        let loaded: ImageBitmap | null = null;
        createImageBitmap(p.photo).then((b) => {
            loaded = b;
            if (live) {
                setBmp(b);
            } else {
                b.close();
            }
        }, (err) => toast(`Could not open the photo: ${(err as Error).message}`, "err"));
        return () => {
            live = false;
            loaded?.close();
        };
    }, [p.photo]);

    // The turned picture, the part outside the crop dimmed and the crop outlined.
    useEffect(() => {
        const c = canvas.current;
        if (!c || !bmp) {
            return;
        }
        const scale = Math.min(1, SHOWN / Math.max(bmp.width, bmp.height));
        const [w, h] = [Math.round(bmp.width * scale), Math.round(bmp.height * scale)];
        const [tw, th] = turnedSize(w, h, turns);
        c.width = tw;
        c.height = th;
        const ctx = c.getContext("2d")!;
        drawTurned(ctx, bmp, w, h, turns);
        if (crop) {
            const [x0, y0, x1, y1] = [crop.x0 * tw, crop.y0 * th, crop.x1 * tw, crop.y1 * th];
            ctx.fillStyle = "rgb(0 43 54 / 0.6)";
            ctx.fillRect(0, 0, tw, y0);
            ctx.fillRect(0, y1, tw, th - y1);
            ctx.fillRect(0, y0, x0, y1 - y0);
            ctx.fillRect(x1, y0, tw - x1, y1 - y0);
            ctx.strokeStyle = "#268bd2";
            ctx.lineWidth = Math.max(2, tw / 300);
            ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        }
    }, [bmp, turns, crop]);

    const at = (e: PointerEvent) => {
        const r = canvas.current!.getBoundingClientRect();
        return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };
    const down = (e: PointerEvent) => {
        drag.current = at(e);
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
        if (drag.current) {
            setCrop(rectBetween(drag.current, at(e)));
        }
    };
    const up = (e: PointerEvent) => {
        if (drag.current) {
            const r = rectBetween(drag.current, at(e));
            drag.current = null;
            setCrop(tooSmall(r) ? null : r); // a click, not a drag, takes the crop away
        }
    };
    const rotate = (by: 1 | -1) => {
        setTurns((t) => turn(t, by));
        setCrop((c) => c && turnRect(c, by));
    };
    const run = async (use: (photo: Blob) => Promise<void>) => {
        setBusy(true);
        try {
            await use(await editedPhoto(p.photo, turns, crop));
        } catch (err) {
            toast((err as Error).message, "err");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal title="Edit photo" onClose={p.onClose}>
            <canvas ref={canvas} class="photo-edit" aria-label="Photo: drag across it to crop"
                onPointerDown={down} onPointerMove={move} onPointerUp={up} />
            <p class="hint">Drag across the photo to crop it. Turn a count written sideways upright before reading it.</p>
            <div class="row">
                <button class="btn" onClick={() => rotate(-1)}>Rotate left</button>
                <button class="btn" onClick={() => rotate(1)}>Rotate right</button>
                {/* Always there: a button showing up mid-drag would move the centered dialog under the pointer. */}
                <button class="btn" disabled={!crop} onClick={() => setCrop(null)}>Clear crop</button>
                {p.onRead && <button class="btn" disabled={busy} onClick={() => run(p.onRead!)}>Read count</button>}
            </div>
            <div class="row">
                <button class="btn primary" disabled={busy || (!turns && !crop)}
                    onClick={() => run(async (photo) => {
                        await p.onSave(photo);
                        p.onClose();
                    })}>
                    Save photo
                </button>
                <button class="btn" onClick={p.onClose}>Cancel</button>
            </div>
        </Modal>
    );
}
