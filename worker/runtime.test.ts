// The Worker in workerd itself, through Miniflare (what wrangler dev runs), with a local KV: that it
// starts at all (a named export that is not a handler stops it there and nowhere else) and that its
// answers hold in the real runtime. Needs the Worker's packages: mise run worker-test.
import { describe, expect, test } from "bun:test";

const dir = new URL(".", import.meta.url).pathname;

describe.skipIf(!process.env.WORKERD)("Worker in workerd", () => {
    test("starts, refuses without the secrets, stores a push and serves it to the read token", async () => {
        // Miniflare 5 takes a new options format; the converter keeps the plain one.
        const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
        const built = await Bun.build({ entrypoints: [`${dir}src/index.ts`], format: "esm", target: "browser" });
        expect(built.success).toBe(true);
        const toml = await Bun.file(`${dir}wrangler.toml`).text();
        const mf = new Miniflare(convertV4MiniflareOptions({
            name: "qr-sort-drive",
            modules: true,
            script: await built.outputs[0].text(),
            compatibilityDate: toml.match(/^compatibility_date = "(.+)"$/m)![1],
            kvNamespaces: ["SNAPSHOT"],
            bindings: { PUSH_SECRET: "push-s3cret", READ_TOKEN: "read-t0ken" },
        }));
        try {
            // dispatchFetch routes through an undici dispatcher that Bun's fetch ignores, so the
            // requests go to workerd's own address instead.
            const url = new URL("/api/drive", await mf.ready).toString();
            const call = async (method: string, token: string, body?: string) => {
                const r = await fetch(url, { method, body,
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
                return { status: r.status, cors: r.headers.get("Access-Control-Allow-Origin"), body: await r.json() };
            };
            expect(await call("GET", "read-t0ken")).toMatchObject({ status: 404, body: { ok: false } });
            const answer = JSON.stringify({ ok: true, folder: "F", read: "2026-10-31T20:00:00.000Z",
                tables: [{ name: "a.csv", csv: "MPN\nNE555\n" }], errors: [], ignored: [] });
            expect(await call("POST", "read-t0ken", answer)).toMatchObject({ status: 401 });
            expect(await call("POST", "push-s3cret", answer)).toEqual({ status: 200, cors: "*",
                body: { ok: true, bytes: answer.length, tables: 1 } });
            expect(await call("GET", "push-s3cret")).toMatchObject({ status: 401 });
            expect(await call("GET", "read-t0ken")).toEqual({ status: 200, cors: "*", body: JSON.parse(answer) });
            const pre = await fetch(url, { method: "OPTIONS", headers: {
                Origin: "https://appassets.androidplatform.net", "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization" } });
            expect(pre.status).toBe(204);
            expect(pre.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
        } finally {
            await mf.dispose();
        }
    }, 60_000);
});
