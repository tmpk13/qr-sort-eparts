import { describe, expect, test } from "bun:test";
import { DOTS_PER_MM, MARGIN, containerLabel, itemLabel, layout, qrModules } from "../src/label.ts";
import { formatWhen, normalizeItem } from "../src/model.ts";

describe("label layout", () => {
    const spec = { payload: "qrsort:bag:7", title: "BAG 7", subtitle: "", wMm: 40, hMm: 30 };

    test("a bag label's QR code is a version 1 symbol", () => {
        expect(qrModules("qrsort:bag:7").size).toBe(21);
        expect(qrModules("qrsort:box:1234").size).toBe(21);
    });

    test("wide label: QR on the left at whole dots per module, text beside it", () => {
        const l = layout(spec, 21);
        expect([l.w, l.h]).toEqual([40 * DOTS_PER_MM, 30 * DOTS_PER_MM]);
        expect(l.qr.scale).toBe(Math.floor((240 - 2 * MARGIN) / 25));
        expect(l.qr.side).toBe(25 * l.qr.scale);
        expect(l.qr.x).toBe(MARGIN);
        expect(l.text.x).toBe(MARGIN + l.qr.side);
        expect(l.text.x + l.text.w + MARGIN).toBe(l.w);
        expect(l.qr.y + l.qr.side).toBeLessThanOrEqual(l.h);
    });

    test("tall label: QR centered on top, text below", () => {
        const l = layout({ ...spec, wMm: 30, hMm: 40 }, 21);
        expect(l.qr.y).toBe(MARGIN);
        expect(l.qr.x).toBe(Math.floor((l.w - l.qr.side) / 2));
        expect(l.text.y).toBe(MARGIN + l.qr.side);
        expect(l.text.w).toBe(l.w);
    });

    test("a parts bag's label: a version 2 symbol even at five-digit numbers, with what, how many and when", () => {
        const created = Date.UTC(2026, 10, 5, 22, 3);
        const item = normalizeItem({ id: "x", seq: 12345, created, mpn: "RC0805FR-0710KL", qty: 100, count: 40,
            project: "Synth" });
        const l = itemLabel(item);
        expect(qrModules(l.payload).size).toBe(25);
        expect(l).toMatchObject({ title: "I-12345", what: "I-12345", file: "item-12345.png" });
        expect(l.subtitle.split("\n")).toEqual(["10k RC0805FR-0710KL", `x100  ${formatWhen(created)}`, "for Synth"]);
        expect(itemLabel(normalizeItem({ id: "y", seq: 2, created, name: "M3 screws", count: 50 })).subtitle)
            .toBe(`M3 screws\nx50  ${formatWhen(created)}`);
        expect(containerLabel("box-3", "Caps")).toEqual({ payload: "qrsort:box:3", title: "BOX 3", subtitle: "Caps",
            what: "Box 3", file: "box-3.png" });
    });

    test("a cap on the dots per module gives the text the room the code leaves", () => {
        const l = layout({ ...spec, maxScale: 4 }, 25);
        expect(l.qr.scale).toBe(4);
        expect(l.text.x).toBe(MARGIN + 29 * 4);
        // On a label too small for the cap, the code still gets what fits.
        expect(layout({ ...spec, wMm: 30, hMm: 15, maxScale: 4 }, 25).qr.scale).toBe(3);
    });

    test("a label too small for 2 dots per module is refused", () => {
        expect(() => layout({ ...spec, wMm: 6, hMm: 6 }, 21)).toThrow(/too large/);
    });
});
