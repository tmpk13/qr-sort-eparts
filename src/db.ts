// IndexedDB persistence: one object store per record kind, photos keyed by item id, id counters.
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { fromDataUrl, toDataUrl } from "./dataurl.ts";
import { makeId, normalizeItem, type Bag, type Batch, type Box, type Data, type Item, type Kind, type Shelf }
    from "./model.ts";

interface Schema extends DBSchema {
    shelves: { key: string; value: Shelf };
    boxes: { key: string; value: Box; indexes: { shelfId: string } };
    bags: { key: string; value: Bag; indexes: { boxId: string } };
    items: { key: string; value: Item; indexes: { bagId: string } };
    batches: { key: string; value: Batch };
    photos: { key: string; value: Blob };
    counters: { key: string; value: number };
}

export interface Backup {
    app: "qr-sort";
    version: 1 | 2 | 3; // 2 added batches, item numbers, counts and merged codes; 3 added photos
    exported: number;
    shelves: Shelf[];
    boxes: Box[];
    bags: Bag[];
    items: Item[];
    batches?: Batch[];
    counters: Record<string, number>;
    /** Item id to the photo as a data URL; absent before version 3. */
    photos?: Record<string, string>;
}

/** Numbers items that have none, after the highest number in use; returns the new counter value. */
export function numberItems(items: Item[], counter: number): number {
    let n = Math.max(counter, ...items.map((i) => i.seq || 0));
    for (const item of [...items].sort((a, b) => a.created - b.created)) {
        if (!item.seq) {
            item.seq = ++n;
        }
    }
    return n;
}

export class Db {
    private constructor(private db: IDBPDatabase<Schema>) {}

    static async open(name = "qr-sort"): Promise<Db> {
        const db = await openDB<Schema>(name, 2, {
            async upgrade(db, oldVersion, _newVersion, tx) {
                if (oldVersion < 1) {
                    db.createObjectStore("shelves", { keyPath: "id" });
                    db.createObjectStore("boxes", { keyPath: "id" }).createIndex("shelfId", "shelfId");
                    db.createObjectStore("bags", { keyPath: "id" }).createIndex("boxId", "boxId");
                    db.createObjectStore("items", { keyPath: "id" }).createIndex("bagId", "bagId");
                    db.createObjectStore("photos");
                    db.createObjectStore("counters");
                }
                if (oldVersion < 2) {
                    db.createObjectStore("batches", { keyPath: "id" });
                    // Every item gets its number now, in the order the items were made.
                    const items = (await tx.objectStore("items").getAll()).map(normalizeItem);
                    const n = numberItems(items, 0);
                    await Promise.all([...items.map((i) => tx.objectStore("items").put(i)),
                        tx.objectStore("counters").put(n, "item")]);
                }
            },
        });
        return new Db(db);
    }

    async all(): Promise<Data> {
        const [shelves, boxes, bags, items, batches] = await Promise.all([
            this.db.getAll("shelves"), this.db.getAll("boxes"), this.db.getAll("bags"), this.db.getAll("items"),
            this.db.getAll("batches"),
        ]);
        return { shelves, boxes, bags, items: items.map(normalizeItem), batches };
    }

    /** The next number from a counter: "shelf", "box", "bag", "batch" or "item". */
    async nextNumber(counter: Kind | "item"): Promise<number> {
        const tx = this.db.transaction("counters", "readwrite");
        const n = ((await tx.store.get(counter)) ?? 0) + 1;
        await tx.store.put(n, counter);
        await tx.done;
        return n;
    }

    /** Makes sure a counter never hands out n again, for a record made with a number of its own. */
    async reserveNumber(counter: Kind | "item", n: number): Promise<void> {
        const tx = this.db.transaction("counters", "readwrite");
        if (((await tx.store.get(counter)) ?? 0) < n) {
            await tx.store.put(n, counter);
        }
        await tx.done;
    }

    async nextId(kind: Kind): Promise<string> {
        return makeId(kind, await this.nextNumber(kind));
    }

    async putBatch(b: Batch): Promise<void> {
        await this.db.put("batches", b);
    }

    /** Removes the batch record; its items stay where they are, no longer marked with it. */
    async deleteBatch(id: string): Promise<void> {
        const tx = this.db.transaction(["batches", "items"], "readwrite");
        const items = (await tx.objectStore("items").getAll()).filter((i) => i.batchId === id);
        await Promise.all([
            ...items.map((i) => tx.objectStore("items").put({ ...i, batchId: null })),
            tx.objectStore("batches").delete(id),
            tx.done,
        ]);
    }

    async putShelf(s: Shelf): Promise<void> {
        await this.db.put("shelves", s);
    }

    async putBoxes(boxes: Box[]): Promise<void> {
        const tx = this.db.transaction("boxes", "readwrite");
        await Promise.all([...boxes.map((b) => tx.store.put(b)), tx.done]);
    }

    async putBag(b: Bag): Promise<void> {
        await this.db.put("bags", b);
    }

    async putItem(item: Item, photo?: Blob | null): Promise<void> {
        const tx = this.db.transaction(["items", "photos"], "readwrite");
        const ops: Promise<unknown>[] = [tx.objectStore("items").put(item)];
        if (photo) {
            ops.push(tx.objectStore("photos").put(photo, item.id));
        } else if (!item.hasPhoto) {
            ops.push(tx.objectStore("photos").delete(item.id));
        }
        await Promise.all([...ops, tx.done]);
    }

    getPhoto(itemId: string): Promise<Blob | undefined> {
        return this.db.get("photos", itemId);
    }

    async deleteItem(id: string): Promise<void> {
        const tx = this.db.transaction(["items", "photos"], "readwrite");
        await Promise.all([tx.objectStore("items").delete(id), tx.objectStore("photos").delete(id), tx.done]);
    }

    /** Removes the bag with everything in it. */
    async deleteBag(id: string): Promise<void> {
        const tx = this.db.transaction(["bags", "items", "photos"], "readwrite");
        const items = await tx.objectStore("items").index("bagId").getAllKeys(id);
        await Promise.all([
            ...items.map((k) => tx.objectStore("items").delete(k)),
            ...items.map((k) => tx.objectStore("photos").delete(k)),
            tx.objectStore("bags").delete(id),
            tx.done,
        ]);
    }

    /** Removes the box; its bags and the items directly in it stay, unplaced. */
    async deleteBox(id: string): Promise<void> {
        const tx = this.db.transaction(["boxes", "bags", "items"], "readwrite");
        const bags = await tx.objectStore("bags").index("boxId").getAll(id);
        const items = (await tx.objectStore("items").getAll()).filter((i) => i.boxId === id);
        await Promise.all([
            ...bags.map((b) => tx.objectStore("bags").put({ ...b, boxId: null })),
            ...items.map((i) => tx.objectStore("items").put({ ...i, boxId: null })),
            tx.objectStore("boxes").delete(id),
            tx.done,
        ]);
    }

    /** Removes the shelf; its boxes stay, unplaced. */
    async deleteShelf(id: string): Promise<void> {
        const tx = this.db.transaction(["shelves", "boxes"], "readwrite");
        const boxes = await tx.objectStore("boxes").index("shelfId").getAll(id);
        await Promise.all([
            ...boxes.map((b) => tx.objectStore("boxes").put({ ...b, shelfId: null, position: null })),
            tx.objectStore("shelves").delete(id),
            tx.done,
        ]);
    }

    async export(): Promise<Backup> {
        const data = await this.all();
        const counters: Record<string, number> = {};
        const tx = this.db.transaction(["counters", "photos"]);
        for (const key of await tx.objectStore("counters").getAllKeys()) {
            counters[key] = (await tx.objectStore("counters").get(key)) ?? 0;
        }
        const ids = await tx.objectStore("photos").getAllKeys();
        const blobs = await tx.objectStore("photos").getAll();
        // Encoding is async, so it runs after the transaction has read everything it needs.
        const photos: Record<string, string> = {};
        for (let i = 0; i < ids.length; i++) {
            photos[ids[i]] = await toDataUrl(blobs[i]);
        }
        return { app: "qr-sort", version: 3, exported: Date.now(), ...data, counters, photos };
    }

    /** Replaces every record with the backup's. Photos come back from version 3 backups; an item
     *  whose photo is missing from the backup (or older backups, which have none) loses its flag. */
    async import(b: Backup): Promise<void> {
        if (b.app !== "qr-sort" || (b.version !== 1 && b.version !== 2 && b.version !== 3)) {
            throw new Error("not a qr-sort backup");
        }
        // Decoded before anything is cleared, so a damaged photo leaves the current records alone.
        const photos = new Map<string, Blob>();
        for (const [id, url] of Object.entries(b.photos ?? {})) {
            photos.set(id, fromDataUrl(url));
        }
        await this.clear();
        const items = (b.items ?? []).map((x) => normalizeItem({ ...x, hasPhoto: photos.has(x.id) }));
        const counters = { ...(b.counters ?? {}) };
        counters.item = numberItems(items, counters.item ?? 0);
        const tx = this.db.transaction(["shelves", "boxes", "bags", "items", "batches", "photos", "counters"],
            "readwrite");
        const ops: Promise<unknown>[] = [
            ...(b.shelves ?? []).map((s) => tx.objectStore("shelves").put(s)),
            ...(b.boxes ?? []).map((x) => tx.objectStore("boxes").put(x)),
            ...(b.bags ?? []).map((x) => tx.objectStore("bags").put(x)),
            ...items.map((x) => tx.objectStore("items").put(x)),
            ...(b.batches ?? []).map((x) => tx.objectStore("batches").put(x)),
            ...items.filter((x) => x.hasPhoto).map((x) => tx.objectStore("photos").put(photos.get(x.id)!, x.id)),
            ...Object.entries(counters).map(([k, v]) => tx.objectStore("counters").put(v, k)),
        ];
        await Promise.all([...ops, tx.done]);
    }

    async clear(): Promise<void> {
        const names = ["shelves", "boxes", "bags", "items", "batches", "photos", "counters"] as const;
        const tx = this.db.transaction(names, "readwrite");
        await Promise.all([...names.map((n) => tx.objectStore(n).clear()), tx.done]);
    }
}
