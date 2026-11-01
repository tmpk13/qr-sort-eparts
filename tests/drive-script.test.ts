// The Drive script (drive/Code.gs) run against stand-ins for the Apps Script services: its settings,
// the token, folder listing through DriveApp, CSV files and sheets, the trash, shortcuts kept inside
// the shared drive, subfolders without loops, and its answer imported.
import "fake-indexeddb/auto";
import { describe, expect, test } from "bun:test";
import { Db } from "../src/db.ts";
import { fetchDrive, importTables } from "../src/importer.ts";
import { Store } from "../src/store.ts";

const SHEET = "application/vnd.google-apps.spreadsheet";
const FOLDER = "application/vnd.google-apps.folder";
const SHORTCUT = "application/vnd.google-apps.shortcut";
const NO_ITEM = "No item with the given ID could be found. Possibly because you have not edited this item or you "
    + "do not have permission to access it.";
const OUTSIDE = "a shortcut out of the shared drive; not followed";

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
}

/** The constants at the top of the script, as its owner fills them in. */
interface Config {
    drive?: string;
    folder?: string;
    recursive?: boolean;
}

const source = await Bun.file(new URL("../drive/Code.gs", import.meta.url)).text();

function configured(c: Config): string {
    const set = (src: string, name: string, value: string) => {
        const line = new RegExp(`^const ${name} = .*;$`, "m");
        expect(line.test(src)).toBe(true);
        return src.replace(line, `const ${name} = ${value};`);
    };
    const s = set(source, "DRIVE_ID", JSON.stringify(c.drive ?? ""));
    return set(set(s, "FOLDER_ID", JSON.stringify(c.folder ?? "")), "RECURSIVE", String(!!c.recursive));
}

function load(files: FakeFile[], config: Config, props: Record<string, string>) {
    const logs: string[] = [];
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
        getLastUpdated: () => new Date("2026-10-30T12:00:00Z"),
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
    const ContentService = {
        MimeType: { JSON: "json" },
        createTextOutput: (text: string) => ({ text, mime: "", setMimeType(m: string) {
            this.mime = m;
            return this;
        } }),
    };
    const PropertiesService = { getScriptProperties: () => ({
        getProperty: (k: string) => props[k] ?? null,
        setProperty: (k: string, v: string) => {
            props[k] = v;
        },
    }) };
    const Utilities = { getUuid: () => crypto.randomUUID() };
    const Logger = { log: (s: string) => logs.push(s) };
    const script: { doGet(e: unknown): { text: string; mime: string }; makeToken(): string; checkFolder(): unknown }
        = new Function("DriveApp", "SpreadsheetApp", "ContentService", "PropertiesService", "Utilities", "Logger",
            `${configured(config)}\nreturn { doGet, makeToken, checkFolder };`)(DriveApp, SpreadsheetApp,
            ContentService, PropertiesService, Utilities, Logger);
    const get = (params: Record<string, string>) => {
        const out = script.doGet({ parameter: params });
        expect(out.mime).toBe("json");
        return JSON.parse(out.text);
    };
    return { ...script, get, logs, props };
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
const names = (r: { tables: { name: string }[] }) => r.tables.map((t) => t.name);

describe("Drive script", () => {
    test("refuses without a token set, a wrong token, no settings, or a folder it may not read", () => {
        const answer = (config: Config, props: Record<string, string>, token = "t") =>
            load(tree, config, props).get({ token });
        expect(answer(LAB, {})).toEqual({ ok: false, error: "TOKEN is not set; run makeToken in the script editor" });
        expect(answer(LAB, { TOKEN: "t" }, "x")).toEqual({ ok: false, error: "wrong or missing token" });
        expect(load(tree, LAB, { TOKEN: "t" }).get({})).toMatchObject({ ok: false });
        expect(answer({}, { TOKEN: "t" })).toEqual({ ok: false,
            error: "DRIVE_ID and FOLDER_ID are empty; set them at the top of Code.gs" });
        expect(answer({ drive: "DRV", folder: "nope" }, { TOKEN: "t" })).toEqual({ ok: false, error: NO_ITEM });
        expect(answer({ drive: "DRV", folder: "E" }, { TOKEN: "t" })).toEqual({ ok: false,
            error: "FOLDER_ID is not in the shared drive DRIVE_ID" });
    });

    test("the request cannot pick another folder", () => {
        const r = load(tree, LAB, { TOKEN: "t" }).get({ token: "t", folder: "E", FOLDER_ID: "E", drive: "E" });
        expect(r.folder).toBe("F");
        expect(names(r)).not.toContain("Link to Private");
    });

    test("reads CSV files and visible sheets by name, follows shortcuts inside the drive, lists the rest", () => {
        const r = load(tree, LAB, { TOKEN: "t" }).get({ token: "t" });
        expect(r.ok).toBe(true);
        expect(r.folder).toBe("F");
        expect(r.tables.map((t: { name: string; kind: string; sheet: string }) => [t.name, t.kind, t.sheet])).toEqual([
            ["Link to Single", "sheet", "Sheet1"],
            ["resistors.csv", "csv", ""],
            ["Stock / Caps", "sheet", "Caps"],
            ["Stock / Logic", "sheet", "Logic"],
        ]);
        expect(r.tables[1]).toEqual({ name: "resistors.csv", file: "resistors.csv", fileId: "c1", kind: "csv", sheet: "",
            modified: "2026-10-30T12:00:00.000Z", url: "https://drive/c1", csv: "MPN,Qty\nRC0805FR-0710KL,100\n" });
        expect(r.tables[0]).toMatchObject({ file: "Link to Single", fileId: "s2", rows: [["MPN"], ["NE555"]] });
        expect(r.tables[3]).toMatchObject({ url: "https://docs/s1#gid=200", rows: [["MPN"], ["SN74LVC1G08DBVR"]] });
        expect(r.errors).toEqual([{ file: "Link to Private", fileId: "s3", error: OUTSIDE },
            { file: "locked.csv", fileId: "c2", error: "Access denied: DriveApp." }]);
        expect(r.ignored).toEqual(["old.xlsx"]);
    });

    test("without DRIVE_ID shortcuts lead anywhere; without FOLDER_ID the drive's top level is read", () => {
        const loose = load(tree, { folder: "F" }, { TOKEN: "t" }).get({ token: "t" });
        expect(names(loose)).toContain("Link to Private");
        const top = load(tree, { drive: "DRV" }, { TOKEN: "t" }).get({ token: "t" });
        expect(top).toMatchObject({ ok: true, folder: "DRV" });
        expect(names(top)).toEqual(["Single"]);
    });

    test("RECURSIVE: subfolders by path, then linked folders inside the drive, each folder once", () => {
        const r = load(tree, { ...LAB, recursive: true }, { TOKEN: "t" }).get({ token: "t" });
        expect(names(r)).toEqual(["Link to Single", "resistors.csv", "Stock / Caps", "Stock / Logic",
            "Archive/2025.CSV"]);
        expect(r.errors.map((e: { file: string; error: string }) => [e.file, e.error])).toEqual([
            ["Link to Private", OUTSIDE], ["locked.csv", "Access denied: DriveApp."], ["Link to nothing", NO_ITEM],
            ["Link to Shared", OUTSIDE]]);
        const loose = load(tree, { folder: "F", recursive: true }, { TOKEN: "t" }).get({ token: "t" });
        expect(names(loose)).toContain("Link to Shared/kits.csv");
    });

    test("makeToken stores a token the web app then accepts; checkFolder logs the tables", () => {
        const s = load(tree, LAB, {});
        const token = s.makeToken();
        expect(token).toMatch(/^[0-9a-f]{32}$/);
        expect(s.props.TOKEN).toBe(token);
        expect(s.get({ token }).ok).toBe(true);
        s.checkFolder();
        expect(s.logs).toContain("resistors.csv: 2 lines");
        expect(s.logs).toContain("Stock / Caps: 2 rows");
        expect(s.logs).toContain("old.xlsx: not a CSV file or Google Sheet");
    });

    test("its answer, fetched and imported, fills the store", async () => {
        const s = load(tree, LAB, { TOKEN: "t" });
        const get = (async (url: string) => new Response(s.doGet({ parameter: Object.fromEntries(new URL(url)
            .searchParams) }).text)) as typeof fetch;
        const reply = await fetchDrive("https://script.google.com/macros/s/ID/exec", "t", get);
        expect(reply.problems).toEqual([`Link to Private: ${OUTSIDE}`, "locked.csv: Access denied: DriveApp.",
            "old.xlsx: not a CSV file or Google Sheet"]);
        const store = new Store();
        await store.init(await Db.open(`test-${crypto.randomUUID()}`));
        const r = await importTables(store, reply.tables, `drive:${reply.folder}`);
        expect(r.tables.map((t) => t.added)).toEqual([1, 1, 1, 1]);
        expect(store.data.bags.map((b) => `${b.id} ${b.name}`).sort()).toEqual(["bag-1 Link to Single", "bag-2 resistors.csv",
            "bag-4 Caps", "bag-5 Stock / Logic"]);
        const item = store.data.items.find((i) => i.mpn === "RC0805FR-0710KL");
        expect(item).toMatchObject({ qty: 100, bagId: "bag-2", type: "resistor", value: "10k" });
        expect(item?.importKey).toStartWith("drive:F:");
        const again = await importTables(store, (await fetchDrive("https://x/exec", "t", get)).tables, "drive:F");
        expect(again.tables.map((t) => t.added)).toEqual([0, 0, 0, 0]);
    });
});
