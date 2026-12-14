// Binary data as text: base64 and data URLs, for photos in JSON backups and files handed to the
// Android app.

export async function base64(blob: Blob): Promise<string> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
}

/** "data:image/jpeg;base64,...": the blob with its type, as one string. */
export async function toDataUrl(blob: Blob): Promise<string> {
    return `data:${blob.type || "application/octet-stream"};base64,${await base64(blob)}`;
}

/** The blob a base64 data URL holds; throws on anything else. */
export function fromDataUrl(url: string): Blob {
    const m = /^data:([^;,]*);base64,(.*)$/s.exec(url);
    if (!m) {
        throw new Error("not a base64 data URL");
    }
    const s = atob(m[2]);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) {
        bytes[i] = s.charCodeAt(i);
    }
    return new Blob([bytes], { type: m[1] });
}
