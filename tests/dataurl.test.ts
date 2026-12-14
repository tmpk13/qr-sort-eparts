// Base64 and data URLs: what photos travel as in backups and files travel as to the Android app.
import { expect, test } from "bun:test";
import { base64, fromDataUrl, toDataUrl } from "../src/dataurl.ts";

test("base64 of a blob larger than one chunk", async () => {
    const bytes = new Uint8Array(100000).map((_, i) => (i * 7) & 255);
    expect(await base64(new Blob([bytes]))).toBe(Buffer.from(bytes).toString("base64"));
});

test("a blob survives a data URL with its type and every byte value", async () => {
    const bytes = new Uint8Array(70000).map((_, i) => (i * 13) & 255);
    const url = await toDataUrl(new Blob([bytes], { type: "image/jpeg" }));
    expect(url).toStartWith("data:image/jpeg;base64,");
    const back = fromDataUrl(url);
    expect(back.type).toBe("image/jpeg");
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(bytes);
});

test("a blob with no type comes back as plain bytes", async () => {
    const back = fromDataUrl(await toDataUrl(new Blob(["abc"])));
    expect(back.type).toBe("application/octet-stream");
    expect(await back.text()).toBe("abc");
});

test("anything but a base64 data URL is refused", () => {
    expect(() => fromDataUrl("data:image/png,raw")).toThrow(/data URL/);
    expect(() => fromDataUrl("https://example.com/a.jpg")).toThrow(/data URL/);
});
