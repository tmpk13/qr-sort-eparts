import { describe, expect, test } from "bun:test";
import { CSV_COLUMNS, csvCell, fileStamp, toCsv } from "../src/csv.ts";
import { itemsUnder, normalizeItem, type Data } from "../src/model.ts";

describe("CSV export", () => {
    test("cells are quoted when they need it and kept from running as formulas", () => {
        expect(csvCell("plain")).toBe("plain");
        expect(csvCell(null)).toBe("");
        expect(csvCell(12)).toBe("12");
        expect(csvCell('say "hi", twice')).toBe('"say ""hi"", twice"');
        expect(csvCell("two\nlines")).toBe('"two\nlines"');
        expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
        expect(csvCell("-ND")).toBe("-ND");
    });

    test("one row per item, places spelled out, shelf order first", () => {
        const data: Data = {
            shelves: [{ id: "shelf-1", name: "Wall", created: 0 }],
            boxes: [{ id: "box-1", name: "", shelfId: "shelf-1", position: 2, created: 0 },
                { id: "box-2", name: "Front", shelfId: "shelf-1", position: 1, created: 0 }],
            bags: [{ id: "bag-1", name: "Caps", boxId: "box-1", created: 0 }, { id: "bag-2", name: "", boxId: "box-2", created: 0 }],
            items: [
                normalizeItem({ id: "a", seq: 1, bagId: "bag-1", mpn: "GRM1", qty: 100, count: 60, source: "mouser",
                    raw: "[)>\x1e06\x1d1PGRM1", created: Date.UTC(2026, 9, 23),
                    changes: [{ at: new Date(2026, 9, 24, 9, 5).getTime(), field: "count", from: 100, to: 60 },
                        { at: new Date(2026, 9, 25, 16, 40).getTime(), field: "flag", from: null, to: "low" }] }),
                normalizeItem({ id: "b", seq: 2, bagId: "bag-2", mpn: "SN74", qty: 10, notes: "a, b", source: "digikey",
                    flags: ["unopened", "low"], project: "Synth" }),
                normalizeItem({ id: "c", seq: 3, batchId: "batch-1", vendorPn: "C1", source: "lcsc" }),
                normalizeItem({ id: "d", seq: 4, bagId: "bag-2", type: "resistor", mpn: "RC0805FR-0710KL", source: "digikey" }),
                normalizeItem({ id: "e", seq: 5, source: "unknown", raw: "hello" }),
                normalizeItem({ id: "f", seq: 6, boxId: "box-2", mpn: "LM358", source: "manual" }),
            ],
            batches: [{ id: "batch-1", code: "K7Q2", name: "", created: 0 }],
        };
        const lines = toCsv(data).split("\r\n");
        expect(lines[0]).toBe(CSV_COLUMNS.join(","));
        expect(lines).toHaveLength(8);
        expect(lines[7]).toBe("");
        expect(lines[1]).toStartWith("I-2,,,,SN74,,10,10,,,,digikey,unopened low,Synth,Bag 2,Box 2: Front,Shelf 1: Wall,1,,"
            + "\"a, b\",,");
        expect(lines[2]).toStartWith("I-4,resistor,10k,,RC0805FR-0710KL,,,,,,,digikey,,,Bag 2,Box 2: Front,");
        // Straight in a box: after that box's bags, with no bag named.
        expect(lines[3]).toStartWith("I-6,,,,LM358,,,,,,,manual,,,,Box 2: Front,Shelf 1: Wall,1,,");
        expect(lines[4]).toStartWith("I-1,,,,GRM1,,100,60,,,,mouser,,,Bag 1: Caps,Box 1,Shelf 1: Wall,2,,,[)> 06 1PGRM1,");
        expect(lines[4]).toEndWith(",2026-10-23T00:00:00.000Z,2026-10-24 09:05 Q-40; 2026-10-25 16:40 +low");
        expect(lines[1]).toEndWith(",");
        expect(lines[5]).toContain("Batch 1 K7Q2");
        expect(lines[6]).toStartWith("I-5,,,,,,,,,,,unknown,unidentified,,,,,,,,hello,");

        // One box: its bags' items and the ones straight in it, nothing else.
        const box2 = toCsv(data, itemsUnder(["box-2"], data)).trim().split("\r\n");
        expect(box2.map((l) => l.split(",")[0])).toEqual(["id", "I-2", "I-4", "I-6"]);
        expect(toCsv(data, [])).toBe(CSV_COLUMNS.join(",") + "\r\n");
    });

    test("export files carry the local date and time", () => {
        expect(fileStamp(new Date(2026, 10, 5, 14, 3))).toBe("2026-11-05-1403");
        expect(fileStamp(new Date(2026, 0, 9, 7, 30))).toBe("2026-01-09-0730");
    });
});
