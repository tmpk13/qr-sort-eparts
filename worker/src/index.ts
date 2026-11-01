// qr-sort's Drive snapshot. The Drive script (drive/Code.gs) POSTs what it read from the folder
// whenever the folder changes, and qr-sort GETs the latest copy. Two secrets: PUSH_SECRET lets the
// script replace the snapshot, READ_TOKEN lets qr-sort read it, so a token copied off a phone
// cannot overwrite anything.
//
// POST /api/drive   Authorization: Bearer <PUSH_SECRET>, body: the script's answer (JSON, ok: true)
//   {"ok": true, "bytes": n, "tables": n}
// GET /api/drive    Authorization: Bearer <READ_TOKEN>
//   the answer as pushed: {"ok": true, "folder", "read", "tables", "errors", "ignored"}
// Anything wrong: {"ok": false, "error": "..."} with a 4xx or 5xx status.

/** The part of a KV namespace used here, so tests can stand in for it. */
export interface Kv {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
}

export interface Env {
    SNAPSHOT: Kv;
    PUSH_SECRET?: string;
    READ_TOKEN?: string;
}

const KEY = "drive";
// A KV value holds at most 25 MiB. Not exported: workerd takes every named export of the main
// module as an entrypoint and refuses to start when one is not a handler.
const MAX_BYTES = 25 * 1024 * 1024;

// qr-sort runs from localhost, a LAN address and the Android app's own origin, so any origin may
// ask; the bearer token is the guard, and no cookies are involved. Authorization has to be named:
// a wildcard in Allow-Headers does not cover it.
const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
};

function reply(body: unknown, status = 200): Response {
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status,
        headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

const refuse = (error: string, status: number) => reply({ ok: false, error }, status);

/** Compares digests, so the time taken says nothing about how much of the secret matched. */
async function same(a: string, b: string): Promise<boolean> {
    const digest = async (s: string) =>
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
    const [x, y] = await Promise.all([digest(a), digest(b)]);
    let diff = 0;
    for (let i = 0; i < x.length; i++) {
        diff |= x[i] ^ y[i];
    }
    return diff === 0;
}

/** Null when the request carries the secret, else the refusal to send. */
async function guard(req: Request, secret: string | undefined, name: string): Promise<Response | null> {
    if (!secret?.trim()) {
        return refuse(`${name} is not set on the Worker; run mise run worker-secrets`, 500);
    }
    const auth = req.headers.get("Authorization") ?? "";
    const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    return given && await same(given, secret.trim()) ? null : refuse("wrong or missing token", 401);
}

async function push(req: Request, env: Env): Promise<Response> {
    const denied = await guard(req, env.PUSH_SECRET, "PUSH_SECRET");
    if (denied) {
        return denied;
    }
    const tooBig = () => refuse(`the snapshot is over ${MAX_BYTES / 1024 / 1024} MiB, more than KV holds`, 413);
    if (Number(req.headers.get("Content-Length") ?? 0) > MAX_BYTES) {
        return tooBig();
    }
    const text = await req.text();
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > MAX_BYTES) {
        return tooBig();
    }
    let answer: { ok?: unknown; tables?: unknown };
    try {
        answer = JSON.parse(text);
    } catch {
        return refuse("the body is not JSON", 400);
    }
    // A failed read is the script's to report; the last good snapshot stays.
    if (answer?.ok !== true || !Array.isArray(answer.tables)) {
        return refuse("not a Drive script answer with ok: true and tables", 400);
    }
    await env.SNAPSHOT.put(KEY, text);
    return reply({ ok: true, bytes, tables: answer.tables.length });
}

async function read(req: Request, env: Env): Promise<Response> {
    const denied = await guard(req, env.READ_TOKEN, "READ_TOKEN");
    if (denied) {
        return denied;
    }
    const text = await env.SNAPSHOT.get(KEY);
    return text === null ? refuse("nothing pushed yet; run startPushing in the Drive script", 404) : reply(text);
}

export default {
    async fetch(req: Request, env: Env): Promise<Response> {
        if (req.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: CORS });
        }
        if (new URL(req.url).pathname !== "/api/drive") {
            return refuse("not found; the snapshot is at /api/drive", 404);
        }
        if (req.method === "POST") {
            return push(req, env);
        }
        if (req.method === "GET") {
            return read(req, env);
        }
        return refuse("only GET and POST", 405);
    },
};
