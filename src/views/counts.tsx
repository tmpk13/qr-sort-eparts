// Reading the counts written on many bags at once: each bag's photo is read for the marker's color in
// turn, the results are listed for checking, and the counts ticked are saved (each logged as Q+n or
// Q-n). Reads that are confident enough and differ from the count on record start ticked.
import { useEffect, useRef, useState } from "preact/hooks";
import { readMarkerCount } from "../marker.ts";
import { itemName, itemTag, type Item } from "../model.ts";
import { settings, useSettings } from "../settings.ts";
import { store } from "../store.ts";
import { Modal, toast } from "../ui.tsx";

interface CountRead {
    item: Item;
    count: number | null; // what was read; null when no number was found
    confidence: number; // 0 to 100
    error: string;
}

export function CountRun(p: { items: Item[]; what: string; onClose: () => void }) {
    const [s] = useSettings();
    const [photos] = useState(() => p.items.filter((i) => i.hasPhoto).sort((a, b) => a.seq - b.seq));
    const [reads, setReads] = useState<CountRead[]>([]);
    const [use, setUse] = useState<Set<string>>(new Set());
    const [running, setRunning] = useState(!!s.marker);
    const stop = useRef(false);

    // Starts on opening; closing the dialog (or Stop) ends it after the photo being read.
    useEffect(() => {
        const marker = settings.value.marker;
        if (!marker) {
            return;
        }
        let gone = false;
        (async () => {
            for (const item of photos) {
                if (gone || stop.current) {
                    break;
                }
                let r: CountRead;
                try {
                    const blob = await store.db.getPhoto(item.id);
                    const read = blob ? await readMarkerCount(blob, marker) : null;
                    r = { item, count: read?.count ?? null, confidence: read ? Math.round(read.confidence) : 0,
                        error: blob ? "" : "the photo is missing" };
                } catch (err) {
                    r = { item, count: null, confidence: 0, error: (err as Error).message };
                }
                if (gone) {
                    break;
                }
                setReads((all) => [...all, r]);
                if (r.count != null && r.confidence >= settings.value.markerConfidence && r.count !== item.count) {
                    setUse((u) => new Set(u).add(item.id));
                }
            }
            if (!gone) {
                setRunning(false);
            }
        })();
        return () => {
            gone = true;
        };
    }, []);

    const toggle = (id: string, on: boolean) => setUse((u) => {
        const next = new Set(u);
        if (on) {
            next.add(id);
        } else {
            next.delete(id);
        }
        return next;
    });
    const save = async () => {
        const counts = new Map(reads.filter((r) => use.has(r.item.id) && r.count != null).map((r) => [r.item.id, r.count!]));
        await store.updateItems([...counts.keys()], (i) => ({ ...i, count: counts.get(i.id)! }));
        toast(`Saved ${counts.size} counts`, "ok");
        p.onClose();
    };
    const without = p.items.length - photos.length;

    return (
        <Modal title={`Read counts: ${p.what}`} onClose={p.onClose}>
            {!s.marker ? <p class="hint">Pick the marker's color in Settings first.</p> : (
                <>
                    <p class="hint" role="status">
                        {running ? `Reading ${Math.min(reads.length + 1, photos.length)} of ${photos.length} photos...`
                            : `Read ${reads.length} of ${photos.length} photos.`}
                        {without ? ` ${without} bags have no photo.` : ""} Counts read at {s.markerConfidence}% or more
                        that differ from the one on record start ticked.
                    </p>
                    <ul class="list">
                        {reads.map((r) => (
                            <li key={r.item.id}>
                                <input type="checkbox" style="width:auto" checked={use.has(r.item.id)} disabled={r.count == null}
                                    aria-label={`Use the count read for ${itemTag(r.item)}`}
                                    onChange={(e) => toggle(r.item.id, (e.currentTarget as HTMLInputElement).checked)} />
                                <div class="grow">
                                    <div class="title">{itemTag(r.item)} {itemName(r.item)}</div>
                                    <div class="small muted">
                                        {r.error || (r.count == null ? "no number in the marker's color"
                                            : `read ${r.count} at ${r.confidence}%`)}
                                    </div>
                                </div>
                                {r.count != null && <span class="badge">{r.item.count ?? "?"} -&gt; {r.count}</span>}
                            </li>
                        ))}
                    </ul>
                    <div class="row">
                        <button class="btn primary" disabled={running || !use.size} onClick={save}>Save {use.size} counts</button>
                        {running && <button class="btn" onClick={() => { stop.current = true; }}>Stop</button>}
                        <button class="btn" onClick={p.onClose}>Close</button>
                    </div>
                </>
            )}
        </Modal>
    );
}
