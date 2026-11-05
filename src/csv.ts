// Spreadsheet export: one row per item, its place spelled out, sorted shelf by shelf.
import { batchTitle, changeText, display, formatWhen, itemTag, placeOfItem, printable, type Data, type Item }
    from "./model.ts";

export const CSV_COLUMNS = ["id", "type", "value", "name", "mpn", "vendor_pn", "bag_qty", "count", "date_code", "lot",
    "country", "source", "flags", "project", "bag", "box", "shelf", "position", "batch", "notes", "code", "created",
    "changes"];

export function csvCell(v: string | number | null | undefined): string {
    let s = v == null ? "" : String(v);
    // Spreadsheets run a cell that starts with = + or @ as a formula.
    if (/^[=+@\t\r]/.test(s)) {
        s = `'${s}`;
    }
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** "2026-11-05-1403": the local date and time an export was made, for its file name. */
export function fileStamp(d = new Date()): string {
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
}

/** The items given (every item when none are), as CSV. */
export function toCsv(data: Data, items: Item[] = data.items): string {
    const rows = items.map((item) => {
        const p = placeOfItem(item, data);
        const batch = data.batches.find((b) => b.id === item.batchId);
        // Placed things first (shelf, then position on it, box, bag), the rest after them.
        const sortKey = [p.shelf ? "0" : "1", display(p.shelf), String(p.box?.position ?? 9999).padStart(4, "0"),
            p.box ? "0" : "1", display(p.box), p.bag ? "0" : "1", display(p.bag), String(item.seq).padStart(8, "0")]
            .join("\t");
        const cells = [itemTag(item), item.type, item.value, item.name, item.mpn, item.vendorPn, item.qty, item.count,
            item.dateCode, item.lot, item.country, item.source, item.flags.join(" "), item.project, display(p.bag),
            display(p.box),
            display(p.shelf),
            p.box?.position ?? null, batch ? batchTitle(batch) : "", item.notes, printable(item.raw),
            item.created ? new Date(item.created).toISOString() : "",
            item.changes.map((c) => `${formatWhen(c.at)} ${changeText(c)}`).join("; ")];
        return { sortKey, cells };
    });
    rows.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    return [CSV_COLUMNS, ...rows.map((r) => r.cells)].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
