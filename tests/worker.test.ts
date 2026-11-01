// The Drive Worker (worker/src/index.ts) on a stand-in KV: the two secrets, what a push must be to
// be stored, the size limit, CORS for qr-sort's origins, and the snapshot read back.
import { describe, expect, test } from "bun:test";
import worker, { type Env, type Kv } from "../worker/src/index.ts";

function env(over: Partial<Env> = {}): Env & { kv: Map<string, string> } {
    const kv = new Map<string, string>();
    const SNAPSHOT: Kv = {
        get: async (k) => kv.get(k) ?? null,
        put: async (k, v) => {
            kv.set(k, v);
        },
    };
    return { SNAPSHOT, PUSH_SECRET: "push-s3cret", READ_TOKEN: "read-t0ken", ...over, kv };
}

const URL_ = "https://qr-sort-drive.example.workers.dev/api/drive";
const ANSWER = { ok: true, folder: "F", read: "2026-10-31T20:00:00.000Z",
    tables: [{ name: "a.csv", csv: "MPN\nNE555\n" }, { name: "Stock", rows: [["MPN"], ["LM358"]] }],
    errors: [], ignored: ["old.xlsx"] };

async function call(e: Env, method: string, auth?: string, body?: string, headers: Record<string, string> = {},
    url = URL_) {
    const r = await worker.fetch(new Request(url, { method, body,
        headers: { ...(auth === undefined ? {} : { Authorization: auth }), ...headers } }), e);
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null };
}

describe("Drive Worker", () => {
    test("a push with the push secret is stored and read back as pushed with the read token", async () => {
        const e = env();
        const text = JSON.stringify(ANSWER);
        const pushed = await call(e, "POST", "Bearer push-s3cret", text);
        expect(pushed).toMatchObject({ status: 200, body: { ok: true, bytes: text.length, tables: 2 } });
        expect(e.kv.get("drive")).toBe(text);
        const read = await call(e, "GET", "Bearer read-t0ken");
        expect(read.status).toBe(200);
        expect(read.body).toEqual(ANSWER);
        expect(read.headers.get("Cache-Control")).toBe("no-store");
        expect(read.headers.get("Access-Control-Allow-Origin")).toBe("*");
    });

    test("each secret opens only its own door; a missing or malformed header opens none", async () => {
        const e = env();
        await call(e, "POST", "Bearer push-s3cret", JSON.stringify(ANSWER));
        const refused = { status: 401, body: { ok: false, error: "wrong or missing token" } };
        expect(await call(e, "GET", "Bearer push-s3cret")).toMatchObject(refused);
        expect(await call(e, "POST", "Bearer read-t0ken", JSON.stringify(ANSWER))).toMatchObject(refused);
        expect(await call(e, "GET")).toMatchObject(refused);
        expect(await call(e, "GET", "read-t0ken")).toMatchObject(refused);
        expect(await call(e, "GET", "Bearer ")).toMatchObject(refused);
        expect(await call(e, "GET", "Bearer read-t0ken-and-more")).toMatchObject(refused);
        expect((await call(e, "GET", "Bearer  read-t0ken ")).status).toBe(200);
    });

    test("an unset secret refuses everyone, an empty token included, and says how to set it", async () => {
        const e = env({ PUSH_SECRET: undefined, READ_TOKEN: " " });
        expect(await call(e, "POST", "Bearer ", JSON.stringify(ANSWER))).toMatchObject({ status: 500,
            body: { ok: false, error: "PUSH_SECRET is not set on the Worker; run mise run worker-secrets" } });
        expect(await call(e, "GET", "Bearer  ")).toMatchObject({ status: 500,
            body: { error: "READ_TOKEN is not set on the Worker; run mise run worker-secrets" } });
        expect(e.kv.size).toBe(0);
    });

    test("only a Drive script answer that read the folder replaces the snapshot", async () => {
        const e = env();
        const good = JSON.stringify(ANSWER);
        await call(e, "POST", "Bearer push-s3cret", good);
        const push = (body: string) => call(e, "POST", "Bearer push-s3cret", body);
        expect(await push("{nope")).toMatchObject({ status: 400, body: { error: "the body is not JSON" } });
        expect(await push(JSON.stringify({ ok: false, error: "FOLDER_ID is not in the shared drive DRIVE_ID" })))
            .toMatchObject({ status: 400, body: { error: "not a Drive script answer with ok: true and tables" } });
        expect((await push(JSON.stringify({ ok: true }))).status).toBe(400);
        expect((await push("null")).status).toBe(400);
        expect(e.kv.get("drive")).toBe(good);
    });

    test("a snapshot over what KV holds is refused, by its Content-Length or its body", async () => {
        const e = env();
        const max = 25 * 1024 * 1024;
        const told = await call(e, "POST", "Bearer push-s3cret", "{}", { "Content-Length": String(max + 1) });
        expect(told).toMatchObject({ status: 413, body: { error: "the snapshot is over 25 MiB, more than KV holds" } });
        const big = JSON.stringify({ ...ANSWER, tables: [{ name: "big.csv", csv: "x".repeat(max) }] });
        expect((await call(e, "POST", "Bearer push-s3cret", big)).status).toBe(413);
        expect(e.kv.size).toBe(0);
    });

    test("nothing pushed yet, another path, another method, and the CORS preflight", async () => {
        const e = env();
        expect(await call(e, "GET", "Bearer read-t0ken")).toMatchObject({ status: 404,
            body: { error: "nothing pushed yet; run startPushing in the Drive script" } });
        expect((await call(e, "GET", "Bearer read-t0ken", undefined, {}, "https://w.example/")).status).toBe(404);
        expect((await call(e, "DELETE", "Bearer push-s3cret")).status).toBe(405);
        const pre = await worker.fetch(new Request(URL_, { method: "OPTIONS", headers: {
            Origin: "https://appassets.androidplatform.net", "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization" } }), e);
        expect(pre.status).toBe(204);
        expect(pre.headers.get("Access-Control-Allow-Origin")).toBe("*");
        expect(pre.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type");
        expect(pre.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST, OPTIONS");
    });
});
