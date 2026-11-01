// Client for the print bridge (bridge.py), which hands label images to the thermal printer. In the
// Android app the app itself is the bridge: it answers /api/* on the page's own origin.

export interface PrinterInfo {
    ok: boolean;
    labelMm: [number, number] | null;
    transport: string;
    error: string;
}

/** What the Android app puts on the page. A WebView never shows the app a request body, so a
 *  label's PNG is handed over first and the print request names it by the token it got back. */
export interface NativeApp {
    stage(pngDataUrl: string): string; // empty when the image could not be decoded
    saveFile(name: string, mime: string, base64: string): void;
}

export function nativeApp(): NativeApp | undefined {
    return (globalThis as { QrSortNative?: NativeApp }).QrSortNative;
}

/** A path on the bridge; an empty base means the server this page came from, as does the app. */
export function bridgeUrl(base: string, path: string): string {
    return nativeApp() ? path : `${base.replace(/\/+$/, "")}${path}`;
}

const url = bridgeUrl;

export async function printerInfo(base: string): Promise<PrinterInfo> {
    try {
        // The app may have to search for the printer over Bluetooth first, which takes 12 s.
        const r = await fetch(url(base, "/api/printer"), { signal: AbortSignal.timeout(nativeApp() ? 30000 : 8000) });
        if (!(r.headers.get("content-type") ?? "").includes("json")) {
            return { ok: false, labelMm: null, transport: "", error: `no bridge at ${base || "this server"} (HTTP ${r.status})` };
        }
        const j = await r.json();
        return { ok: !!j.ok, labelMm: j.label_mm ?? null, transport: j.transport ?? "", error: j.error ?? "" };
    } catch (err) {
        return { ok: false, labelMm: null, transport: "", error: `no bridge: ${(err as Error).message}` };
    }
}

export async function printPng(base: string, png: Blob, density: number): Promise<void> {
    const app = nativeApp();
    let path = `/api/print?density=${density}`;
    if (app) {
        const token = app.stage(`data:image/png;base64,${await base64(png)}`);
        if (!token) {
            throw new Error("the app could not read the label image");
        }
        path += `&label=${encodeURIComponent(token)}`;
    }
    const r = await fetch(url(base, path), {
        method: "POST",
        ...(app ? {} : { headers: { "Content-Type": "image/png" }, body: png }),
        signal: AbortSignal.timeout(60000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) {
        throw new Error(j.error ?? `print failed (${r.status})`);
    }
}

export async function base64(blob: Blob): Promise<string> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
}

/** Saves a file: a download in a browser, the system's save dialog in the app (a WebView cannot
 *  download a blob URL). */
export function downloadBlob(blob: Blob, filename: string): void {
    const app = nativeApp();
    if (app) {
        void base64(blob).then((b) => app.saveFile(filename, blob.type || "application/octet-stream", b));
        return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
