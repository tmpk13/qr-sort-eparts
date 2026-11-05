// Turning and cropping a photo: the geometry the editor and the saved photo share.
import { describe, expect, test } from "bun:test";
import { cropPixels, rectBetween, tooSmall, turn, turnedSize, turnRect } from "../src/photo.ts";

describe("photo editing", () => {
    test("quarter turns wrap around and swap the sides on odd turns", () => {
        expect(turn(0, -1)).toBe(3);
        expect(turn(3, 1)).toBe(0);
        expect(turn(1, 1)).toBe(2);
        expect(turnedSize(400, 300, 1)).toEqual([300, 400]);
        expect(turnedSize(400, 300, 2)).toEqual([400, 300]);
    });

    test("a drag in any direction is the rectangle between its ends, inside the picture", () => {
        expect(rectBetween({ x: 0.8, y: 0.9 }, { x: 0.2, y: 0.1 })).toEqual({ x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.9 });
        expect(rectBetween({ x: -0.2, y: 0.5 }, { x: 1.3, y: 0.6 })).toEqual({ x0: 0, y0: 0.5, x1: 1, y1: 0.6 });
        expect(tooSmall({ x0: 0.5, y0: 0.5, x1: 0.51, y1: 0.9 })).toBe(true);
        expect(tooSmall({ x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.3 })).toBe(false);
    });

    test("a crop follows the picture when it is turned", () => {
        // The top left quarter of a picture is its top right quarter once turned clockwise.
        const r = { x0: 0, y0: 0, x1: 0.5, y1: 0.5 };
        expect(turnRect(r, 1)).toEqual({ x0: 0.5, y0: 0, x1: 1, y1: 0.5 });
        expect(turnRect(r, -1)).toEqual({ x0: 0, y0: 0.5, x1: 0.5, y1: 1 });
        const odd = { x0: 0.1, y0: 0.2, x1: 0.4, y1: 0.9 };
        const back = turnRect(turnRect(odd, 1), -1);
        const four = [1, 1, 1, 1].reduce((acc) => turnRect(acc, 1), odd);
        for (const k of ["x0", "y0", "x1", "y1"] as const) {
            expect(back[k]).toBeCloseTo(odd[k], 10);
            expect(four[k]).toBeCloseTo(odd[k], 10);
        }
    });

    test("a crop in whole pixels, at least one each way, inside the picture", () => {
        expect(cropPixels({ x0: 0.25, y0: 0.5, x1: 0.75, y1: 1 }, 400, 300)).toEqual({ x: 100, y: 150, w: 200, h: 150 });
        expect(cropPixels({ x0: 1, y0: 1, x1: 1, y1: 1 }, 400, 300)).toEqual({ x: 399, y: 299, w: 1, h: 1 });
    });
});
