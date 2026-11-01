// The Drive script (drive/Code.gs) run against stand-ins for the Apps Script services: its settings,
// folder listing through DriveApp, CSV files and sheets, the trash, shortcuts kept inside the shared
// drive, subfolders without loops; sending to the Worker only when the folder changed, the timer; and
// what it sends, stored by the Worker, fetched and imported.
import "fake-indexeddb/auto";
import { describe, expect, test } from "bun:test";
import { Db } from "../src/db.ts";
import { fetchDrive, importTables } from "../src/importer.ts";
import { Store } from "../src/store.ts";
import worker, { type Env } from "../worker/src/index.ts";

const SHEET = "application/vnd.google-apps.spreadsheet";
const FOLDER = "application/vnd.google-apps.folder";
const SHORTCUT = "application/vnd.google-apps.shortcut";
const NO_ITEM = "No item with the given ID could be found. Possibly because you have not edited this item or you "
    + "do not have permission to access it.";
const OUTSIDE = "a shortcut out of the shared drive; not followed";
const UPDATED = "2026-10-30T12:00:00.000Z";

interface FakeFile {
    id: string;
    name: string;
    mimeType: string; // for a shortcut, that of its target
    parent: string;
    csv?: string;
    sheets?: { name: string; hidden?: boolean; rows: string[][] }[];
    target?: string; // a shortcut to this id
    broken?: boolean; // reading it fails
    trashed?: boolean;
    updated?: string; // last changed, else UPDATED
}

/** The constants at the top of the script, as its owner fills them in. */
interface Config {
    drive?: string;
    folder?: string;
    recursive?: boolean;
    worker?: string;
    minutes?: number;
}

interface Sent {
    url: string;
    options: { method: string; contentType: string; headers: Record<string, string>; payload: string;
        muteHttpExceptions: boolean };
}

interface Trigger {
    handler: string;
    minutes: number;
    getHandlerFunction(): string;
}

const source = await Bun.file(new URL("../drive/Code.gs", import.meta.url)).text();

function configured(c: Config): string {
    const set = (src: string, name: string, value: string) => {
        const line = new RegExp(`^const ${name} = .*;$`, "m");
        expect(line.test(src)).toBe(true);
        return src.replace(line, `const ${name} = ${value};`);
    };
    let s = set(source, "DRIVE_ID", JSON.stringify(c.drive ?? ""));
    s = set(set(s, "FOLDER_ID", JSON.stringify(c.folder ?? "")), "RECURSIVE", String(!!c.recursive));
    return set(set(s, "WORKER_URL", JSON.stringify(c.worker ?? "")), "EVERY_MINUTES", String(c.minutes ?? 15));
}

function load(files: FakeFile[], config: Config, given: Record<string, string> = {}) {
    const props = { ...given }; // the script properties, which push() writes to
    const logs: string[] = [];
    const sent: Sent[] = [];
    const triggers: Trigger[] = [];
    const state = { code: 200, text: '{"ok":true}', busy: false };
    const find = (id: string, folder: boolean) => {
        const f = files.find((x) => x.id === id && !x.target && (x.mimeType === FOLDER) === folder);
        if (!f) {
            throw new Error(NO_ITEM);
        }
        return f;
    };
    const iterator = <T>(list: T[]) => {
        let i = 0;
        return { hasNext: () => i < list.length, next: () => list[i++] };
    };
    const parents = (f: FakeFile) => iterator(files.filter((x) => x.id === f.parent && x.mimeType === FOLDER && !x.target)
        .map(folder));
    const file = (f: FakeFile) => ({
        getId: () => f.id,
        getName: () => f.name,
        getMimeType: () => (f.target ? SHORTCUT : f.mimeType),
        getTargetId: () => f.target ?? null,
        getTargetMimeType: () => (f.target ? f.mimeType : null),
        getParents: () => parents(f),
        isTrashed: () => !!f.trashed,
        getLastUpdated: () => new Date(f.updated ?? UPDATED),
        getUrl: () => `https://drive/${f.id}`,
        getBlob: () => ({ getDataAsString: () => {
            if (f.broken) {
                throw new Error("Access denied: DriveApp.");
            }
            return f.csv!;
        } }),
    });
    function folder(f: FakeFile): unknown {
        return {
            getId: () => f.id,
            getName: () => f.name,
            getParents: () => parents(f),
            isTrashed: () => !!f.trashed,
            getFiles: () => iterator(files.filter((x) => x.parent === f.id && (x.target || x.mimeType !== FOLDER))
                .map(file)),
            getFolders: () => iterator(files.filter((x) => x.parent === f.id && !x.target && x.mimeType === FOLDER)
                .map(folder)),
        };
    }
    const DriveApp = {
        getFolderById: (id: string) => folder(find(id, true)),
        getFileById: (id: string) => file(find(id, false)),
    };
    const SpreadsheetApp = {
        openById: (id: string) => ({
            getUrl: () => `https://docs/${id}`,
            getSheets: () => find(id, false).sheets!.map((s, i) => ({
                getName: () => s.name,
                isSheetHidden: () => !!s.hidden,
                getSheetId: () => i * 100,
                getDataRange: () => ({ getDisplayValues: () => s.rows }),
            })),
        }),
    };
    const PropertiesService = { getScriptProperties: () => ({
        getProperty: (k: string) => props[k] ?? null,
        setProperty: (k: string, v: string) => {
            props[k] = v;
        },
    }) };
    const UrlFetchApp = { fetch: (url: string, options: Sent["options"]) => {
        sent.push({ url, options });
        return { getResponseCode: () => state.code, getContentText: () => state.text };
    } };
    const ScriptApp = {
        newTrigger: (handler: string) => ({ timeBased: () => ({ everyMinutes: (minutes: number) => ({ create: () => {
            const t = { handler, minutes, getHandlerFunction: () => handler };
            triggers.push(t);
            return t;
        } }) }) }),
        getProjectTriggers: () => [...triggers],
        deleteTrigger: (t: Trigger) => {
            triggers.splice(triggers.indexOf(t), 1);
        },
    };
    const LockService = { getScriptLock: () => ({ tryLock: () => !state.busy, releaseLock: () => {} }) };
    // Apps Script's digests are signed bytes.
    const Utilities = {
        DigestAlgorithm: { SHA_256: "SHA_256" },
        Charset: { UTF_8: "UTF_8" },
        computeDigest: (_: string, text: string) => [...new Bun.CryptoHasher("sha256").update(text).digest()]
            .map((b) => (b > 127 ? b - 256 : b)),
        base64Encode: (bytes: number[]) => Buffer.from(bytes.map((b) => b & 255)).toString("base64"),
    };
    const Logger = { log: (s: string) => logs.push(s) };
    const names = ["DriveApp", "SpreadsheetApp", "PropertiesService", "UrlFetchApp", "ScriptApp", "LockService",
        "Utilities", "Logger"];
    const script: { push(): string; pushNow(): string; startPushing(): string; stopPushing(): void;
        checkFolder(): unknown; answer_(): any } = new Function(...names,
        `${configured(config)}\nreturn { push, pushNow, startPushing, stopPushing, checkFolder, answer_ };`)(DriveApp,
        SpreadsheetApp, PropertiesService, UrlFetchApp, ScriptApp, LockService, Utilities, Logger);
    return { ...script, logs, props, sent, triggers, state };
}

// A shared drive DRV holding the folder F, and someone's own folder E outside it.
const tree: FakeFile[] = [
    { id: "DRV", name: "Lab", mimeType: FOLDER, parent: "" },
    { id: "F", name: "Parts lists", mimeType: FOLDER, parent: "DRV" },
    { id: "c1", name: "resistors.csv", mimeType: "text/csv", parent: "F", csv: "MPN,Qty\nRC0805FR-0710KL,100\n" },
    { id: "s1", name: "Stock", mimeType: SHEET, parent: "F", sheets: [
        { name: "Caps", rows: [["MPN", "Bag"], ["GRM188R71H104KA93D", "Bag 4: Caps"]] },
        { name: "Lookup", hidden: true, rows: [["x"]] },
        { name: "Logic", rows: [["MPN"], ["SN74LVC1G08DBVR"]] }] },
    { id: "x1", name: "old.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        parent: "F" },
    { id: "c2", name: "locked.csv", mimeType: "text/csv", parent: "F", broken: true },
    { id: "c4", name: "deleted.csv", mimeType: "text/csv", parent: "F", csv: "MPN\nGONE\n", trashed: true },
    { id: "s2", name: "Single", mimeType: SHEET, parent: "DRV", sheets: [{ name: "Sheet1", rows: [["MPN"], ["NE555"]] }] },
    { id: "k1", name: "Link to Single", mimeType: SHEET, parent: "F", target: "s2" },
    { id: "d1", name: "Archive", mimeType: FOLDER, parent: "F" },
    { id: "c3", name: "2025.CSV", mimeType: "text/plain", parent: "d1", csv: "MPN\nLM358\n" },
    { id: "k2", name: "Back to the top", mimeType: FOLDER, parent: "d1", target: "F" },
    { id: "k4", name: "Link to Archive", mimeType: FOLDER, parent: "F", target: "d1" },
    { id: "k5", name: "Link to nothing", mimeType: FOLDER, parent: "F", target: "gone" },
    { id: "E", name: "My Drive", mimeType: FOLDER, parent: "" },
    { id: "s3", name: "Private", mimeType: SHEET, parent: "E", sheets: [{ name: "Sheet1", rows: [["MPN"], ["SECRET1"]] }] },
    { id: "k6", name: "Link to Private", mimeType: SHEET, parent: "F", target: "s3" },
    { id: "d2", name: "Shared", mimeType: FOLDER, parent: "E" },
    { id: "c5", name: "kits.csv", mimeType: "text/csv", parent: "d2", csv: "MPN\nTL072\n" },
    { id: "k3", name: "Link to Shared", mimeType: FOLDER, parent: "F", target: "d2" },
];

const LAB = { drive: "DRV", folder: "F" };
const SENDING = { ...LAB, worker: "https://qr-sort-drive.lab.workers.dev/" };
const SECRET = { PUSH_SECRET: "push-s3cret" };
const names = (r: { tables: { name: string }[] }) => r.tables.map((t) => t.name);

describe("Drive script: reading the folder", () => {
    test("refuses with no settings, a folder it may not read, or a folder outside the drive", () => {
        expect(load(tree, {}).answer_()).toEqual({ ok: false,
            error: "DRIVE_ID and FOLDER_ID are empty; set them at the top of Code.gs" });
        expect(load(tree, { drive: "DRV", folder: "nope" }).answer_()).toEqual({ ok: false, error: NO_ITEM });
        expect(load(tree, { drive: "DRV", folder: "E" }).answer_()).toEqual({ ok: false,
            error: "FOLDER_ID is not in the shared drive DRIVE_ID" });
    });

    test("reads CSV files and visible sheets by name, follows shortcuts inside the drive, lists the rest", () => {
        const r = load(tree, LAB).answer_();
        expect(r.ok).toBe(true);
        expect(r.folder).toBe("F");
        expect(r.tables.map((t: { name: string; kind: string; sheet: string }) => [t.name, t.kind, t.sheet])).toEqual([
            ["Link to Single", "sheet", "Sheet1"],
            ["resistors.csv", "csv", ""],
            ["Stock / Caps", "sheet", "Caps"],
            ["Stock / Logic", "sheet", "Logic"],
        ]);
        expect(r.tables[1]).toEqual({ name: "resistors.csv", file: "resistors.csv", fileId: "c1", kind: "csv", sheet: "",
            modified: UPDATED, url: "https://drive/c1", csv: "MPN,Qty\nRC0805FR-0710KL,100\n" });
        expect(r.tables[0]).toMatchObject({ file: "Link to Single", fileId: "s2", rows: [["MPN"], ["NE555"]] });
        expect(r.tables[3]).toMatchObject({ url: "https://docs/s1#gid=200", rows: [["MPN"], ["SN74LVC1G08DBVR"]] });
        expect(r.errors).toEqual([{ file: "Link to Private", fileId: "s3", error: OUTSIDE },
            { file: "locked.csv", fileId: "c2", error: "Access denied: DriveApp." }]);
        expect(r.ignored).toEqual(["old.xlsx"]);
    });

    test("a shortcut's time of change is its target's", () => {
        const files = tree.map((f) => (f.id === "s2" ? { ...f, updated: "2026-10-31T09:00:00.000Z" } : f));
        expect(load(files, LAB).answer_().tables[0]).toMatchObject({ name: "Link to Single",
            modified: "2026-10-31T09:00:00.000Z" });
    });

    test("without DRIVE_ID shortcuts lead anywhere; without FOLDER_ID the drive's top level is read", () => {
        expect(names(load(tree, { folder: "F" }).answer_())).toContain("Link to Private");
        const top = load(tree, { drive: "DRV" }).answer_();
        expect(top).toMatchObject({ ok: true, folder: "DRV" });
        expect(names(top)).toEqual(["Single"]);
    });

    test("RECURSIVE: subfolders by path, then linked folders inside the drive, each folder once", () => {
        const r = load(tree, { ...LAB, recursive: true }).answer_();
        expect(names(r)).toEqual(["Link to Single", "resistors.csv", "Stock / Caps", "Stock / Logic",
            "Archive/2025.CSV"]);
        expect(r.errors.map((e: { file: string; error: string }) => [e.file, e.error])).toEqual([
            ["Link to Private", OUTSIDE], ["locked.csv", "Access denied: DriveApp."], ["Link to nothing", NO_ITEM],
            ["Link to Shared", OUTSIDE]]);
        expect(names(load(tree, { folder: "F", recursive: true }).answer_())).toContain("Link to Shared/kits.csv");
    });

    test("checkFolder logs the tables and the problems, or what is wrong with the settings", () => {
        const s = load(tree, LAB);
        s.checkFolder();
        expect(s.logs).toContain("resistors.csv: 2 lines");
        expect(s.logs).toContain("Stock / Caps: 2 rows");
        expect(s.logs).toContain("old.xlsx: not a CSV file or Google Sheet");
        const wrong = load(tree, {});
        wrong.checkFolder();
        expect(wrong.logs).toEqual(["error: DRIVE_ID and FOLDER_ID are empty; set them at the top of Code.gs"]);
    });
});

describe("Drive script: sending to the Worker", () => {
    test("refuses without the Worker's URL or the push secret, before reading anything", () => {
        expect(() => load(tree, LAB, SECRET).push()).toThrow("WORKER_URL is empty; set it at the top of Code.gs");
        expect(() => load(tree, SENDING, { PUSH_SECRET: " " }).push())
            .toThrow("PUSH_SECRET is not set; add it in Project Settings > Script properties");
        expect(() => load(tree, { worker: "https://w.example" }, SECRET).push()).toThrow(/DRIVE_ID and FOLDER_ID/);
    });

    test("POSTs the folder as JSON to /api/drive with the secret in a header", () => {
        const s = load(tree, SENDING, SECRET);
        expect(s.push()).toBe("sent 4 tables, 2 files not read");
        expect(s.sent).toHaveLength(1);
        const { url, options } = s.sent[0];
        expect(url).toBe("https://qr-sort-drive.lab.workers.dev/api/drive");
        expect(options).toMatchObject({ method: "post", contentType: "application/json", muteHttpExceptions: true,
            headers: { Authorization: "Bearer push-s3cret" } });
        const body = JSON.parse(options.payload);
        expect(body).toMatchObject({ ok: true, folder: "F", ignored: ["old.xlsx"] });
        expect(names(body)).toEqual(["Link to Single", "resistors.csv", "Stock / Caps", "Stock / Logic"]);
        expect(Date.parse(body.read)).toBeGreaterThan(Date.now() - 60_000);
    });

    test("sends again only when a file changed, came, went or was renamed, or after a day", () => {
        const files = structuredClone(tree);
        const s = load(files, SENDING, SECRET);
        expect(s.push()).toStartWith("sent");
        expect(s.push()).toBe("unchanged");
        expect(s.sent).toHaveLength(1);
        files.find((f) => f.id === "s1")!.updated = "2026-10-31T10:00:00.000Z"; // a cell edited
        expect(s.push()).toStartWith("sent");
        expect(s.push()).toBe("unchanged");
        files.push({ id: "c9", name: "new.csv", mimeType: "text/csv", parent: "F", csv: "MPN\nTL431\n" });
        expect(s.push()).toStartWith("sent");
        files.find((f) => f.id === "c1")!.name = "resistors 2025.csv";
        expect(s.push()).toStartWith("sent");
        files.find((f) => f.id === "c9")!.trashed = true;
        expect(s.push()).toStartWith("sent");
        expect(s.push()).toBe("unchanged");
        s.props.PUSHED_AT = String(Date.now() - 25 * 60 * 60 * 1000);
        expect(s.push()).toStartWith("sent");
        expect(s.sent).toHaveLength(6);
        expect(s.pushNow()).toStartWith("sent");
        expect(s.sent).toHaveLength(7);
        expect(s.logs.at(-1)).toStartWith("sent");
    });

    test("a refusal from the Worker is raised and the next run tries again; a run already going is left alone", () => {
        const s = load(tree, SENDING, SECRET);
        s.state.code = 401;
        s.state.text = '{"ok":false,"error":"wrong or missing token"}';
        expect(() => s.push()).toThrow('the Worker answered 401: {"ok":false,"error":"wrong or missing token"}');
        expect(s.props.PUSHED).toBeUndefined();
        s.state.code = 200;
        expect(s.push()).toStartWith("sent");
        s.state.busy = true;
        expect(s.pushNow()).toBe("another send is running");
        expect(s.sent).toHaveLength(2);
    });

    test("startPushing sends once and leaves one timer on push; stopPushing removes it", () => {
        const s = load(tree, { ...SENDING, minutes: 5 }, SECRET);
        expect(s.startPushing()).toStartWith("sent");
        s.startPushing();
        expect(s.triggers.map((t) => [t.handler, t.minutes])).toEqual([["push", 5]]);
        expect(s.logs).toContain("looking for changes every 5 minutes");
        s.stopPushing();
        expect(s.triggers).toEqual([]);
        const unset = load(tree, LAB, SECRET);
        expect(() => unset.startPushing()).toThrow(/WORKER_URL/);
        expect(unset.triggers).toEqual([]);
    });

    test("what it sends, stored by the Worker and fetched with the read token, fills the store once", async () => {
        const kv = new Map<string, string>();
        const env: Env = { PUSH_SECRET: "push-s3cret", READ_TOKEN: "read-t0ken", SNAPSHOT: {
            get: async (k) => kv.get(k) ?? null,
            put: async (k, v) => {
                kv.set(k, v);
            },
        } };
        const s = load(tree, SENDING, SECRET);
        s.push();
        const { url, options } = s.sent[0];
        const stored = await worker.fetch(new Request(url, { method: "POST", body: options.payload,
            headers: { ...options.headers, "Content-Type": options.contentType } }), env);
        expect(stored.status).toBe(200);
        const get = (async (u: string, init?: RequestInit) => worker.fetch(new Request(u, init), env)) as typeof fetch;
        const reply = await fetchDrive("https://qr-sort-drive.lab.workers.dev", "read-t0ken", get);
        expect(reply.problems).toEqual([`Link to Private: ${OUTSIDE}`, "locked.csv: Access denied: DriveApp.",
            "old.xlsx: not a CSV file or Google Sheet"]);
        const store = new Store();
        await store.init(await Db.open(`test-${crypto.randomUUID()}`));
        const r = await importTables(store, reply.tables, `drive:${reply.folder}`);
        expect(r.tables.map((t) => t.added)).toEqual([1, 1, 1, 1]);
        expect(store.data.bags.map((b) => `${b.id} ${b.name}`).sort()).toEqual(["bag-1 Link to Single",
            "bag-2 resistors.csv", "bag-4 Caps", "bag-5 Stock / Logic"]);
        const item = store.data.items.find((i) => i.mpn === "RC0805FR-0710KL");
        expect(item).toMatchObject({ qty: 100, bagId: "bag-2", type: "resistor", value: "10k" });
        expect(item?.importKey).toStartWith("drive:F:");
        const again = await importTables(store, (await fetchDrive("https://qr-sort-drive.lab.workers.dev", "read-t0ken",
            get)).tables, "drive:F");
        expect(again.tables.map((t) => t.added)).toEqual([0, 0, 0, 0]);
    });
});
