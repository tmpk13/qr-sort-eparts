// Turning and cropping a photo: the geometry, kept apart from the canvas so it can be tested. A crop
// is a rectangle in fractions (0 to 1) of the turned picture, so it holds at any display size.
import type { Region } from "./scanner.ts";

/** Quarter turns clockwise, 0 to 3. */
export type Turns = 0 | 1 | 2 | 3;

export function turn(turns: Turns, by: 1 | -1): Turns {
    return (((turns + by) % 4) + 4) % 4 as Turns;
}

/** The size of a w by h picture after the turns. */
export function turnedSize(w: number, h: number, turns: Turns): [number, number] {
    return turns % 2 ? [h, w] : [w, h];
}

/** The rectangle between two points (fractions), whichever way it was dragged, inside the picture. */
export function rectBetween(a: { x: number; y: number }, b: { x: number; y: number }): Region {
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return { x0: clamp(Math.min(a.x, b.x)), y0: clamp(Math.min(a.y, b.y)), x1: clamp(Math.max(a.x, b.x)),
        y1: clamp(Math.max(a.y, b.y)) };
}

/** A crop too small to mean anything (a click rather than a drag): 2% of a side. */
export function tooSmall(r: Region): boolean {
    return r.x1 - r.x0 < 0.02 || r.y1 - r.y0 < 0.02;
}

/** The same part of the picture after it is turned a quarter clockwise (1) or back (-1). */
export function turnRect(r: Region, by: 1 | -1): Region {
    // Clockwise, a point (x, y) goes to (1 - y, x); back, to (y, 1 - x).
    return by === 1 ? { x0: 1 - r.y1, y0: r.x0, x1: 1 - r.y0, y1: r.x1 } : { x0: r.y0, y0: 1 - r.x1, x1: r.y1, y1: 1 - r.x0 };
}

/** The crop in whole pixels of a w by h picture, at least one pixel each way. */
export function cropPixels(r: Region, w: number, h: number): { x: number; y: number; w: number; h: number } {
    const x = Math.min(w - 1, Math.max(0, Math.round(r.x0 * w)));
    const y = Math.min(h - 1, Math.max(0, Math.round(r.y0 * h)));
    return { x, y, w: Math.max(1, Math.min(w - x, Math.round(r.x1 * w) - x)), h: Math.max(1, Math.min(h - y, Math.round(r.y1 * h) - y)) };
}

/**
 * Draws the picture turned onto a canvas of its turned size: rotate about the origin, then shift
 * back into view (a quarter clockwise moves it left of the origin by its height, and so on).
 */
export function drawTurned(ctx: CanvasRenderingContext2D, image: CanvasImageSource, w: number, h: number, turns: Turns): void {
    ctx.save();
    ctx.rotate((turns * Math.PI) / 2);
    const [dx, dy] = turns === 1 ? [0, -h] : turns === 2 ? [-w, -h] : turns === 3 ? [-w, 0] : [0, 0];
    ctx.drawImage(image, dx, dy, w, h);
    ctx.restore();
}

/** The picture turned and cropped, at full resolution, as a JPEG. */
export async function editedPhoto(image: Blob, turns: Turns, crop: Region | null): Promise<Blob> {
    const bmp = await createImageBitmap(image);
    const [tw, th] = turnedSize(bmp.width, bmp.height, turns);
    const turned = document.createElement("canvas");
    turned.width = tw;
    turned.height = th;
    drawTurned(turned.getContext("2d")!, bmp, bmp.width, bmp.height, turns);
    bmp.close();
    const c = crop ? cropPixels(crop, tw, th) : { x: 0, y: 0, w: tw, h: th };
    const out = document.createElement("canvas");
    out.width = c.w;
    out.height = c.h;
    out.getContext("2d")!.drawImage(turned, c.x, c.y, c.w, c.h, 0, 0, c.w, c.h);
    return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error("JPEG encoding failed"))),
        "image/jpeg", 0.92));
}
