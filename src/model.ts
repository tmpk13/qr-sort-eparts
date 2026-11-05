// Data model shared by the views, the database and the tests.
import { TYPES } from "./parse.ts";
import { compareValues, valueFromPartNumber } from "./value.ts";

export interface Shelf {
    id: string; // "shelf-3"
    name: string;
    created: number;
}

export interface Box {
    id: string; // "box-3"
    name: string;
    shelfId: string | null;
    position: number | null; // 1 is the leftmost box on its shelf
    created: number;
}

export interface Bag {
    id: string; // "bag-3"
    name: string;
    boxId: string | null;
    created: number;
}

export interface Batch {
    id: string; // "batch-3"
    code: string; // random uniquifier, so batches stay distinct across browsers and restores
    name: string;
    created: number;
}

export interface Item {
    id: string;
    seq: number; // short number shown as "I-12", unique within this database
    bagId: string | null;
    boxId: string | null; // the box it sits in directly, outside any bag; null when it is in a bag
    batchId: string | null; // the batch it was scanned in, until that batch is cleared
    type: string;
    value: string; // component value as usually written ("10k", "100nF"); guessed from the part number, editable
    name: string;
    mpn: string; // manufacturer part number
    vendorPn: string; // distributor part number (DigiKey, Mouser, LCSC)
    qty: number | null; // bag quantity: what the label said
    count: number | null; // current count on hand
    dateCode: string;
    lot: string;
    country: string;
    notes: string;
    // What the code on the bag was: digikey, mouser, lcsc, iso15434, ocr, unknown (no part number), manual, or
    // import (a row of a parts list).
    source: string;
    raw: string; // the decoded code, verbatim
    merged: string[]; // raw codes of later bags that older versions summed into this record
    flags: string[]; // markers on the record: UNIDENTIFIED, and the user's own ("unopened", "uncounted")
    project: string; // what the parts are for; "" when nothing says
    changes: Change[]; // what changed since it was saved first, oldest first
    importKey: string; // on records imported from a parts list: the same row imported again has the same key
    hasPhoto: boolean;
    created: number;
    updated: number;
}

/** One change to a saved record: its count, its bag quantity, where it is, a flag, its project. */
export interface Change {
    at: number; // when, in ms since 1970
    field: "count" | "qty" | "place" | "flag" | "project";
    from: string | number | null; // the place is a bag or box id; a flag is in `to` when added, in `from` when taken off
    to: string | number | null;
}

export interface Data {
    shelves: Shelf[];
    boxes: Box[];
    bags: Bag[];
    items: Item[];
    batches: Batch[];
}

export function emptyData(): Data {
    return { shelves: [], boxes: [], bags: [], items: [], batches: [] };
}

export type Kind = "shelf" | "box" | "bag" | "batch";
export type LabelKind = "box" | "bag";

export const KIND_TITLE: Record<Kind, string> = { shelf: "Shelf", box: "Box", bag: "Bag", batch: "Batch" };

export function makeId(kind: Kind, n: number): string {
    return `${kind}-${n}`;
}

export function kindOf(id: string): Kind | null {
    const k = id.split("-")[0];
    return k === "shelf" || k === "box" || k === "bag" || k === "batch" ? k : null;
}

/** "bag-7" -> "Bag 7". */
export function title(id: string): string {
    const [k, n] = id.split("-");
    const kind = kindOf(id);
    return kind ? `${KIND_TITLE[kind]} ${n}` : id;
}

/** "bag-7" + "Resistors" -> "Bag 7: Resistors". */
export function display(thing: { id: string; name: string } | null | undefined): string {
    if (!thing) {
        return "";
    }
    return thing.name ? `${title(thing.id)}: ${thing.name}` : title(thing.id);
}

export function itemName(item: Pick<Item, "name" | "mpn" | "vendorPn" | "raw" | "flags">): string {
    return item.name || item.mpn || item.vendorPn || printable(item.raw)
        || (unidentifiedKind(item) === "photo" ? "(photo, no code)" : "(unnamed)");
}

/** The short id shown next to an item: "I-12". */
export function itemTag(item: Pick<Item, "seq">): string {
    return item.seq ? `I-${item.seq}` : "I-?";
}

/** Control characters (the separators inside bag codes) shown as spaces. */
export function printable(text: string): string {
    return text.replace(/[\x00-\x1f]+/g, " ").trim();
}

/**
 * The flag on a record nobody has identified yet: it goes where it was scanned like any other and
 * keeps the flag, wherever it is moved, until it gets a part number or a name.
 */
export const UNIDENTIFIED = "unidentified";

/**
 * What an unidentified record has to go on: a code with no part number in it ("code"), or no code
 * at all, usually a photo ("photo").
 */
export type Unidentified = "code" | "photo";

export function isUnidentified(item: Pick<Item, "flags">): boolean {
    return item.flags.includes(UNIDENTIFIED);
}

export function unidentifiedKind(item: Pick<Item, "flags" | "raw">): Unidentified | null {
    return !isUnidentified(item) ? null : item.raw ? "code" : "photo";
}

/**
 * Flags typed as a list ("uncounted, Unopened low"): lower case, each once, split on spaces, commas
 * and semicolons (so a CSV cell of flags reads back), unidentified left out since the store sets it.
 */
export function parseFlags(text: string): string[] {
    return [...new Set(text.toLowerCase().split(/[\s,;]+/).filter((f) => f && f !== UNIDENTIFIED))];
}

/** The flags with one flag added or taken away. */
export function withFlag(flags: string[], flag: string, on: boolean): string[] {
    return on ? (flags.includes(flag) ? flags : [...flags, flag]) : flags.filter((f) => f !== flag);
}

/**
 * A new record with the flags armed on the flag buttons (for the next bag or every bag) and the
 * project the next bags are for, unless it names one itself.
 */
export function forScan(item: Item, armed: { scanFlags: Record<string, string>; scanProject: string }): Item {
    const flags = Object.keys(armed.scanFlags).reduce((all, f) => withFlag(all, f, true), item.flags);
    return { ...item, flags, project: item.project || armed.scanProject.trim() };
}

/** What differs between a stored record and its next version, as changes made at `at`. */
export function changesBetween(before: Item, after: Item, at: number): Change[] {
    const out: Change[] = [];
    const add = (field: Change["field"], from: Change["from"], to: Change["to"]) => out.push({ at, field, from, to });
    if (before.count !== after.count) {
        add("count", before.count, after.count);
    }
    if (before.qty !== after.qty) {
        add("qty", before.qty, after.qty);
    }
    if (placeIdOf(before) !== placeIdOf(after)) {
        add("place", placeIdOf(before), placeIdOf(after));
    }
    // Unidentified comes and goes with a part number or a name, which the log does not follow.
    after.flags.filter((f) => f !== UNIDENTIFIED && !before.flags.includes(f)).forEach((f) => add("flag", null, f));
    before.flags.filter((f) => f !== UNIDENTIFIED && !after.flags.includes(f)).forEach((f) => add("flag", f, null));
    if (before.project.trim() !== after.project.trim()) {
        add("project", before.project.trim(), after.project.trim());
    }
    return out;
}

/** A change as written in the history and the CSV: "Q-2", "Q=40", "to Bag 3", "+unopened", "project Synth". */
export function changeText(c: Change): string {
    switch (c.field) {
        case "count": {
            if (c.from == null || c.to == null) {
                return c.to == null ? "Q cleared" : `Q=${c.to}`;
            }
            const d = Number(c.to) - Number(c.from);
            return `Q${d > 0 ? "+" : ""}${d}`;
        }
        case "qty":
            return `bag qty ${c.from ?? "none"} -> ${c.to ?? "none"}`;
        case "place":
            return c.to ? `to ${title(String(c.to))}` : `out of ${title(String(c.from))}`;
        case "flag":
            return c.to ? `+${c.to}` : `-${c.from}`;
        default:
            return c.to ? `project ${c.to}` : "no project";
    }
}

/** "2026-11-05 14:03", local time. */
export function formatWhen(ms: number): string {
    const d = new Date(ms);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Every project named on an item, sorted. */
export function projectsOf(items: Pick<Item, "project">[]): string[] {
    return [...new Set(items.map((i) => i.project.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/** What identifies a record by hand: a part number or a name. */
export function hasIdentity(item: Pick<Item, "mpn" | "vendorPn" | "name">): boolean {
    return !!(item.mpn.trim() || item.vendorPn.trim() || item.name.trim());
}

/** "Batch 3 K7Q2, Oct 23 14:05" (or its name when it has one). */
export function batchTitle(b: Batch): string {
    const when = new Date(b.created).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit",
        minute: "2-digit" });
    return `${title(b.id)} ${b.code}${b.name ? `: ${b.name}` : ""}, ${when}`;
}

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I to misread

export function randomCode(n = 4): string {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    return [...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

/** Fills in fields that records from older versions lack. */
export function normalizeItem(x: Partial<Item> & { id: string }): Item {
    return {
        seq: 0, bagId: null, boxId: null, batchId: null, type: "", name: "", mpn: "", vendorPn: "", qty: null,
        dateCode: "", lot: "", country: "", notes: "", source: "manual", raw: "", hasPhoto: false, importKey: "",
        project: "", created: 0, updated: 0, ...x,
        count: x.count === undefined ? x.qty ?? null : x.count,
        merged: x.merged ?? [],
        changes: x.changes ?? [],
        // A record from before values were kept gets one read from its part number, once.
        value: x.value ?? valueFromPartNumber(x.mpn ?? ""),
        // Before flags the source said it: a code with no part number, or a photo with no code.
        flags: x.flags ?? (x.source === "unknown" || x.source === "photo" ? [UNIDENTIFIED] : []),
    };
}

/**
 * The place inside which one label counts once: the box when the bag is in one, else the bag; the
 * box an item sits in directly; else the batch, else "loose".
 */
export function scopeOf(item: Pick<Item, "bagId" | "boxId" | "batchId">, data: Pick<Data, "bags">): string {
    if (item.bagId) {
        return data.bags.find((b) => b.id === item.bagId)?.boxId ?? item.bagId;
    }
    return item.boxId ?? item.batchId ?? "loose";
}

/**
 * An earlier record of the same label in the same place: the same bag scanned twice. Different
 * bags of one part are separate records, even with the same part number.
 */
export function findRescan(item: Item, data: Pick<Data, "bags" | "items">): Item | undefined {
    if (!item.raw) {
        return undefined;
    }
    const scope = scopeOf(item, data);
    return data.items.find((o) => o.id !== item.id && (o.raw === item.raw || o.merged.includes(item.raw))
        && scopeOf(o, data) === scope);
}

export type ItemOrder = "scanned" | "type";

/** Types in the order of TYPES, ones typed in by hand after them alphabetically, no type last. */
function compareTypes(a: string, b: string): number {
    const rank = (t: string) => (!t ? 2 : TYPES.includes(t) ? 0 : 1);
    return rank(a) - rank(b) || (TYPES.includes(a) && TYPES.includes(b) ? TYPES.indexOf(a) - TYPES.indexOf(b)
        : a.localeCompare(b));
}

/** Items as scanned, or by type, then value (by size), then name with unidentified ones last. */
export function sortItems(items: Item[], order: ItemOrder): Item[] {
    const scanned = (a: Item, b: Item) => a.created - b.created || a.seq - b.seq;
    if (order !== "type") {
        return [...items].sort(scanned);
    }
    return [...items].sort((a, b) => compareTypes(a.type.toLowerCase(), b.type.toLowerCase())
        || (a.value && b.value ? compareValues(a.value, b.value) : Number(!a.value) - Number(!b.value))
        || Number(isUnidentified(a)) - Number(isUnidentified(b))
        || itemName(a).localeCompare(itemName(b), undefined, { numeric: true }) || scanned(a, b));
}

export const QR_PREFIX = "qrsort:";

/** The text printed into a bag or box label's QR code. */
export function qrPayload(id: string): string {
    const [kind, n] = id.split("-");
    return `${QR_PREFIX}${kind}:${n}`;
}

export function parseQrPayload(text: string): { kind: LabelKind; id: string } | null {
    const m = /^qrsort:(box|bag):(\d+)$/.exec(text.trim());
    return m ? { kind: m[1] as LabelKind, id: makeId(m[1] as LabelKind, Number(m[2])) } : null;
}

export const ITEM_PREFIX = "qrsort:item:";

/**
 * When a record was made, as an item label carries it: "202611052203" (UTC, to the minute). UTC so
 * the label still matches after the device's time zone changes; the label's text shows local time.
 */
export function labelStamp(created: number): string {
    const d = new Date(created);
    // A record with no valid time (a hand-edited backup) still gets a label, one no other record shares.
    return Number.isNaN(d.getTime()) ? "000000000000" : d.toISOString().slice(0, 16).replace(/[-T:]/g, "");
}

/**
 * The text printed into a parts bag's own label: its number and when it was made. The number alone is
 * unique only in this database; with the time, a label from another database (or a number given again
 * after a restore of an older backup) is told apart instead of moving the wrong record.
 */
export function itemPayload(item: Pick<Item, "seq" | "created">): string {
    return `${ITEM_PREFIX}${item.seq}:${labelStamp(item.created)}`;
}

export interface ItemLabel {
    seq: number;
    stamp: string;
}

export function parseItemPayload(text: string): ItemLabel | null {
    const m = /^qrsort:item:(\d+):(\d{12})$/.exec(text.trim());
    return m ? { seq: Number(m[1]), stamp: m[2] } : null;
}

/** The record an item label belongs to; "other" when its number is taken here by a record made at another time. */
export function itemByLabel(items: Item[], label: ItemLabel): Item | "other" | undefined {
    const item = items.find((i) => i.seq === label.seq);
    return !item ? undefined : labelStamp(item.created) === label.stamp ? item : "other";
}

export type Guide =
    | { kind: "here" }
    | { kind: "left" | "right"; steps: number }
    | { kind: "shelf"; shelfId: string } // the target sits on another shelf
    | { kind: "unknown" }; // the seen box or the target has no place on a shelf

/** Where the target box is, relative to a box the camera can see. */
export function guide(seen: Box, target: Box): Guide {
    if (seen.id === target.id) {
        return { kind: "here" };
    }
    if (target.shelfId == null || target.position == null) {
        return { kind: "unknown" };
    }
    if (seen.shelfId !== target.shelfId) {
        return { kind: "shelf", shelfId: target.shelfId };
    }
    if (seen.position == null) {
        return { kind: "unknown" };
    }
    const d = target.position - seen.position;
    return d > 0 ? { kind: "right", steps: d } : { kind: "left", steps: -d };
}

export interface Place {
    bag: Bag | null;
    box: Box | null;
    shelf: Shelf | null;
}

type Places = Pick<Data, "shelves" | "boxes" | "bags">;

export function placeOfBag(bagId: string | null, data: Places): Place {
    const bag = data.bags.find((b) => b.id === bagId) ?? null;
    const box = data.boxes.find((b) => b.id === bag?.boxId) ?? null;
    const shelf = data.shelves.find((s) => s.id === box?.shelfId) ?? null;
    return { bag, box, shelf };
}

/** Where an item is: its bag with the bag's box and shelf, or the box it sits in directly. */
export function placeOfItem(item: Pick<Item, "bagId" | "boxId">, data: Places): Place {
    if (item.bagId) {
        return placeOfBag(item.bagId, data);
    }
    const box = data.boxes.find((b) => b.id === item.boxId) ?? null;
    const shelf = data.shelves.find((s) => s.id === box?.shelfId) ?? null;
    return { bag: null, box, shelf };
}

/** The bag an item is in, else the box it sits in directly, else null. */
export function placeIdOf(item: Pick<Item, "bagId" | "boxId">): string | null {
    return item.bagId ?? item.boxId ?? null;
}

/** The fields that put an item into a bag ("bag-3"), directly into a box ("box-2"), or nowhere (null). */
export function placeFields(placeId: string | null): Pick<Item, "bagId" | "boxId"> {
    const kind = placeId ? kindOf(placeId) : null;
    return kind === "bag" ? { bagId: placeId, boxId: null } : kind === "box" ? { bagId: null, boxId: placeId }
        : { bagId: null, boxId: null };
}

export function placeText(p: Place): string {
    const parts: string[] = [];
    if (p.bag) {
        parts.push(display(p.bag));
    }
    if (p.box) {
        parts.push(display(p.box));
    }
    if (p.shelf) {
        parts.push(display(p.shelf) + (p.box?.position != null ? ` #${p.box.position}` : ""));
    }
    return parts.length ? parts.join(" in ") : "not placed";
}

/**
 * Every item under the shelves, boxes and bags given (in their bags, and in the boxes outside any
 * bag), with the items named by their own keys: what an export of a selection holds.
 */
export function itemsUnder(ids: string[], data: Pick<Data, "boxes" | "bags" | "items">): Item[] {
    const of = (kind: Kind) => ids.filter((id) => kindOf(id) === kind);
    const shelves = new Set(of("shelf"));
    const boxes = new Set([...of("box"), ...data.boxes.filter((b) => b.shelfId && shelves.has(b.shelfId)).map((b) => b.id)]);
    const bags = new Set([...of("bag"), ...data.bags.filter((b) => b.boxId && boxes.has(b.boxId)).map((b) => b.id)]);
    const items = new Set(ids);
    return data.items.filter((i) => items.has(i.id) || (i.bagId ? bags.has(i.bagId) : !!i.boxId && boxes.has(i.boxId)));
}

export interface Hit {
    kind: "item" | "bag" | "box";
    id: string;
    score: number;
}

/** Every word of the query must occur in the record or its containers; higher scores first. */
export function search(query: string, data: Data, limit = 50): Hit[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
        return [];
    }
    const hits: Hit[] = [];
    const consider = (kind: Hit["kind"], id: string, primary: string, rest: string) => {
        const p = primary.toLowerCase();
        const all = `${p} ${rest.toLowerCase()}`;
        let score = 0;
        for (const w of words) {
            if (!all.includes(w)) {
                return;
            }
            score += p.startsWith(w) ? 3 : p.includes(w) ? 2 : 1;
        }
        hits.push({ kind, id, score });
    };
    for (const item of data.items) {
        const place = placeOfItem(item, data);
        const kind = unidentifiedKind(item);
        consider("item", item.id, `${item.mpn} ${item.name} ${itemTag(item)} ${item.value}`,
            [item.vendorPn, item.type, item.notes, item.lot, item.dateCode, item.project, display(place.bag), display(place.box),
                ...item.flags, kind === "photo" ? "photo no code" : kind === "code" ? printable(item.raw) : ""].join(" "));
    }
    for (const bag of data.bags) {
        consider("bag", bag.id, display(bag), display(data.boxes.find((b) => b.id === bag.boxId)));
    }
    for (const box of data.boxes) {
        consider("box", box.id, display(box), display(data.shelves.find((s) => s.id === box.shelfId)));
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
