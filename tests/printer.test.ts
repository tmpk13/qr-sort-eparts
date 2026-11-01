// The print client against the bridge and inside the Android app, with fetch and the app stubbed.
import { afterEach, describe, expect, test } from "bun:test";
import { base64, bridgeUrl, downloadBlob, printPng, printerInfo, type NativeApp } from "../src/printer.ts";

interface Call {
    url: string;
    init: RequestInit;
}

const realFetch = globalThis.fetch;
const g = globalThis as { QrSortNative?: NativeApp };

function stubFetch(reply: (url: string) => Response): Call[] {
    const calls: Call[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        calls.push({ url: String(input), init });
        return reply(String(input));
    }) as typeof fetch;
    return calls;
}

function stubApp(token = "t1"): { staged: string[]; saved: [string, string, string][] } {
    const staged: string[] = [];
    const saved: [string, string, string][] = [];
    g.QrSortNative = {
        stage: (png) => {
            staged.push(png);
            return token;
        },
        saveFile: (name, mime, b64) => void saved.push([name, mime, b64]),
    };
    return { staged, saved };
}

afterEach(() => {
    globalThis.fetch = realFetch;
    delete g.QrSortNative;
});

const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255])], { type: "image/png" });

describe("through the bridge", () => {
    test("paths join the bridge base", () => {
        expect(bridgeUrl("http://pc:8790//", "/api/printer")).toBe("http://pc:8790/api/printer");
        expect(bridgeUrl("", "/api/led")).toBe("/api/led");
    });

    test("a print posts the PNG itself", async () => {
        const calls = stubFetch(() => Response.json({ ok: true }));
        await printPng("http://pc:8790", png, 5);
        expect(calls.map((c) => c.url)).toEqual(["http://pc:8790/api/print?density=5"]);
        expect(calls[0].init.body).toBe(png);
        expect(calls[0].init.headers).toEqual({ "Content-Type": "image/png" });
    });
});

describe("in the Android app", () => {
    test("the app answers on the page's own origin, whatever bridge is set", async () => {
        stubApp();
        expect(bridgeUrl("http://pc:8790", "/api/printer")).toBe("/api/printer");
        const calls = stubFetch(() => Response.json({ ok: true, label_mm: [40, 30], transport: "bluetooth" }));
        expect(await printerInfo("http://pc:8790")).toEqual({ ok: true, labelMm: [40, 30], transport: "bluetooth", error: "" });
        expect(calls[0].url).toBe("/api/printer");
    });

    test("a print hands the PNG to the app, then names it in a request without a body", async () => {
        const app = stubApp("7");
        const calls = stubFetch(() => Response.json({ ok: true, label_mm: [40, 30] }));
        await printPng("http://pc:8790", png, 6);
        expect(app.staged).toEqual([`data:image/png;base64,${Buffer.from(await png.arrayBuffer()).toString("base64")}`]);
        expect(calls.map((c) => c.url)).toEqual(["/api/print?density=6&label=7"]);
        expect(calls[0].init.method).toBe("POST");
        expect(calls[0].init.body).toBeUndefined();
    });

    test("the printer's error reaches the caller", async () => {
        stubApp();
        stubFetch(() => Response.json({ ok: false, error: "printer not found; is it on?" }, { status: 503 }));
        await expect(printPng("", png, 4)).rejects.toThrow("printer not found; is it on?");
    });

    test("an image the app cannot decode is not sent", async () => {
        stubApp("");
        const calls = stubFetch(() => Response.json({ ok: true }));
        await expect(printPng("", png, 4)).rejects.toThrow("could not read the label image");
        expect(calls).toEqual([]);
    });

    test("files are saved through the app", async () => {
        const app = stubApp();
        downloadBlob(new Blob(["a,b\n1,2\n"], { type: "text/csv" }), "qr-sort.csv");
        await new Promise((r) => setTimeout(r, 10));
        expect(app.saved).toEqual([["qr-sort.csv", "text/csv", Buffer.from("a,b\n1,2\n").toString("base64")]]);
    });
});

test("base64 of a blob larger than one chunk", async () => {
    const bytes = new Uint8Array(100000).map((_, i) => (i * 7) & 255);
    expect(await base64(new Blob([bytes]))).toBe(Buffer.from(bytes).toString("base64"));
});
