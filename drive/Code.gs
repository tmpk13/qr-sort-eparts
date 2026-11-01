// qr-sort Drive import: reads every CSV file and Google Sheet in one folder of a shared drive and,
// whenever something in it changed, sends their cells as JSON to qr-sort's Drive Worker (worker/ in
// the qr-sort repository). qr-sort's "Import from Drive" reads the latest copy from the Worker.
// Nothing here is deployed or answers requests; a timer runs push() every few minutes.
//
// Setup, in an Apps Script project (script.google.com) of an account that can read the folder:
//   1. Paste this file as Code.gs and fill in DRIVE_ID, FOLDER_ID and WORKER_URL below.
//   2. Project Settings > Script properties > Add script property: PUSH_SECRET, with the value
//      `mise run worker-secrets` printed.
//   3. Run checkFolder from the editor to see what will be sent, then startPushing once: it asks
//      for the permissions, sends the folder and sets the timer. stopPushing removes the timer.
//
// The timer runs as the account that ran startPushing, and stops if that account is removed. A run
// that fails (Worker unreachable, folder gone) is emailed to that account; Triggers > the trigger's
// menu sets how often.
//
// Apps Script works out the permissions to ask for from the code, and may ask for full Drive and
// Sheets access although this script only reads them. To ask for no more than it needs, tick "Show
// appsscript.json manifest file in editor" in Project Settings and add this entry to that manifest
// before step 3:
//   "oauthScopes": ["https://www.googleapis.com/auth/drive.readonly",
//                   "https://www.googleapis.com/auth/spreadsheets.readonly",
//                   "https://www.googleapis.com/auth/script.external_request",
//                   "https://www.googleapis.com/auth/script.scriptapp"]
//
// POST <WORKER_URL>/api/drive with Authorization: Bearer <PUSH_SECRET>
//   {"ok": true, "folder": "<id>", "read": "<ISO time>",
//    "tables": [{"name", "file", "fileId", "kind": "csv" | "sheet", "sheet", "modified", "url",
//                "csv": "<file text>" (CSV files) or "rows": [["cell", ...], ...] (sheets, as shown)}],
//    "errors": [{"file", "fileId", "error"}],    files that could not be read
//    "ignored": ["<name>", ...]}                  other files in the folder

// The shared drive: the last part of its URL with its top level open
// (drive.google.com/drive/folders/<id>). The folder must be in it, and shortcuts to anything outside
// it are not followed. Empty: FOLDER_ID may be any folder the account can read, shortcuts included.
const DRIVE_ID = "";
// The folder to read: the last part of its URL. Empty: the shared drive's top level.
const FOLDER_ID = "";
// Also read the folder's subfolders, and folders it has shortcuts to.
const RECURSIVE = false;
// The Drive Worker, as `mise run worker-deploy` printed it: https://qr-sort-drive.<you>.workers.dev
const WORKER_URL = "";
// How often the timer looks for changes, in minutes: 1, 5, 10, 15 or 30.
const EVERY_MINUTES = 15;

const SHEET_TYPE = "application/vnd.google-apps.spreadsheet";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const SHORTCUT_TYPE = "application/vnd.google-apps.shortcut";
const CSV_TYPES = ["text/csv", "text/comma-separated-values", "application/csv"];
// Sent again after a day even when nothing changed, so a Worker whose copy was lost gets it back,
// and a file that became readable without being edited shows up.
const RESEND_MS = 24 * 60 * 60 * 1000;

/** The timer's run: sends the folder when it changed since the last send. */
function push() {
    return push_(false);
}

/** Sends the folder now, changed or not, and logs what happened. */
function pushNow() {
    const result = push_(true);
    Logger.log(result);
    return result;
}

/** Sends the folder once, then sets the timer (replacing an earlier one). */
function startPushing() {
    const result = pushNow();
    stopPushing();
    ScriptApp.newTrigger("push").timeBased().everyMinutes(EVERY_MINUTES).create();
    Logger.log("looking for changes every " + EVERY_MINUTES + " minutes");
    return result;
}

/** Removes the timer. */
function stopPushing() {
    ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === "push")
        .forEach((t) => ScriptApp.deleteTrigger(t));
}

/** Logs what would be sent: each table with its row count, then the problems. */
function checkFolder() {
    const r = answer_();
    if (!r.ok) {
        Logger.log("error: " + r.error);
        return r;
    }
    r.tables.forEach((t) => Logger.log(t.name + ": " + (t.rows ? t.rows.length + " rows"
        : t.csv.split(/\r\n|\r|\n/).filter((line) => line.trim()).length + " lines")));
    r.errors.forEach((x) => Logger.log(x.file + ": " + x.error));
    r.ignored.forEach((name) => Logger.log(name + ": not a CSV file or Google Sheet"));
    return r;
}

/** The folder read in full, or {ok: false, error} when the settings or the folder are wrong. */
function answer_() {
    try {
        const folder = folder_();
        return read_(folder, list_(folder));
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

function push_(force) {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(1000)) {
        return "another send is running";
    }
    try {
        const props = PropertiesService.getScriptProperties();
        const url = WORKER_URL.trim().replace(/\/+$/, "");
        if (!url) {
            throw new Error("WORKER_URL is empty; set it at the top of Code.gs");
        }
        const secret = (props.getProperty("PUSH_SECRET") || "").trim();
        if (!secret) {
            throw new Error("PUSH_SECRET is not set; add it in Project Settings > Script properties");
        }
        const folder = folder_();
        const listing = list_(folder);
        const print = fingerprint_(url, folder, listing);
        const age = Date.now() - Number(props.getProperty("PUSHED_AT") || 0);
        if (!force && print === props.getProperty("PUSHED") && age < RESEND_MS) {
            return "unchanged";
        }
        const answer = read_(folder, listing);
        const r = UrlFetchApp.fetch(url + "/api/drive", {
            method: "post",
            contentType: "application/json",
            headers: { Authorization: "Bearer " + secret },
            payload: JSON.stringify(answer),
            muteHttpExceptions: true,
        });
        if (r.getResponseCode() !== 200) {
            throw new Error("the Worker answered " + r.getResponseCode() + ": " + r.getContentText().slice(0, 300));
        }
        props.setProperty("PUSHED", print);
        props.setProperty("PUSHED_AT", String(Date.now()));
        return "sent " + answer.tables.length + " tables, " + answer.errors.length + " files not read";
    } finally {
        lock.releaseLock();
    }
}

/** The folder the settings name, checked to be inside DRIVE_ID. */
function folder_() {
    const folderId = FOLDER_ID.trim() || DRIVE_ID.trim();
    if (!folderId) {
        throw new Error("DRIVE_ID and FOLDER_ID are empty; set them at the top of Code.gs");
    }
    const folder = DriveApp.getFolderById(folderId);
    if (!inDrive_(folder)) {
        throw new Error("FOLDER_ID is not in the shared drive DRIVE_ID");
    }
    return { id: folderId, folder: folder };
}

/**
 * What identifies the folder's state without reading any file: the settings, and each file's id,
 * name and time of last change (a sheet's changes with its cells). Equal fingerprints, nothing to send.
 */
function fingerprint_(url, folder, listing) {
    const text = JSON.stringify([url, DRIVE_ID, folder.id, RECURSIVE, listing.entries.map((e) =>
        [e.name, e.fileId, e.modified || "", e.error || ""]), listing.ignored]);
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
    return Utilities.base64Encode(digest);
}

/** Reads the listed files in their order: their tables, and the files that could not be read. */
function read_(folder, listing) {
    const out = { ok: true, folder: folder.id, read: new Date().toISOString(), tables: [], errors: [],
        ignored: listing.ignored };
    for (const e of listing.entries) {
        try {
            if (e.error) {
                throw new Error(e.error);
            }
            const meta = { name: e.name, file: e.file, fileId: e.fileId, modified: e.modified };
            out.tables.push(...(e.type === SHEET_TYPE ? readSheets_(meta) : [readCsv_(meta)]));
        } catch (err) {
            out.errors.push({ file: e.name, fileId: e.fileId, error: err.message });
        }
    }
    return out;
}

/** Whether a file or folder is in the shared drive DRIVE_ID, whose top folder has the drive's id. */
function inDrive_(item) {
    const drive = DRIVE_ID.trim();
    for (let at = item, depth = 0; drive && at && depth < 100; depth++) {
        if (at.getId() === drive) {
            return true;
        }
        const parents = at.getParents();
        at = parents.hasNext() ? parents.next() : null;
    }
    return !drive;
}

/** The folder's CSV files and sheets to read, in order, and the names of the other files. */
function list_(folder) {
    const listing = { entries: [], ignored: [] };
    listFolder_(folder.folder, "", listing, new Set());
    return listing;
}

/**
 * The folder's files by name, shortcuts taken as what they point to; when recursive, then its
 * subfolders, then folders it has shortcuts to. A folder is listed once, so a shortcut back up the
 * tree ends there. A file that cannot be followed is an entry with its error, kept in its place.
 */
function listFolder_(folder, path, out, seen) {
    if (seen.has(folder.getId())) {
        return;
    }
    seen.add(folder.getId());
    const linked = [];
    for (const f of children_(folder.getFiles())) {
        const shortcut = f.getMimeType() === SHORTCUT_TYPE;
        const id = shortcut ? f.getTargetId() : f.getId();
        const type = shortcut ? f.getTargetMimeType() : f.getMimeType();
        const name = path + f.getName();
        if (type === FOLDER_TYPE) {
            linked.push({ id: id, name: name });
            continue;
        }
        if (type !== SHEET_TYPE && !CSV_TYPES.includes(type) && !/\.csv$/i.test(f.getName())) {
            out.ignored.push(name);
            continue;
        }
        try {
            const file = shortcut ? DriveApp.getFileById(id) : f;
            if (shortcut && !inDrive_(file)) {
                throw new Error("a shortcut out of the shared drive; not followed");
            }
            out.entries.push({ name: name, file: f.getName(), fileId: id, type: type,
                modified: file.getLastUpdated().toISOString() });
        } catch (err) {
            out.entries.push({ name: name, fileId: id, error: err.message });
        }
    }
    if (!RECURSIVE) {
        return;
    }
    for (const sub of children_(folder.getFolders())) {
        listFolder_(sub, path + sub.getName() + "/", out, seen);
    }
    for (const link of linked) {
        try {
            const target = DriveApp.getFolderById(link.id);
            if (!inDrive_(target)) {
                throw new Error("a shortcut out of the shared drive; not followed");
            }
            listFolder_(target, link.name + "/", out, seen);
        } catch (err) {
            out.entries.push({ name: link.name, fileId: link.id, error: err.message });
        }
    }
}

/** What a DriveApp iterator holds, leaving out the trash, by name. */
function children_(it) {
    const list = [];
    while (it.hasNext()) {
        const x = it.next();
        if (!x.isTrashed()) {
            list.push(x);
        }
    }
    return list.sort((a, b) => a.getName().localeCompare(b.getName()));
}

function readCsv_(meta) {
    const file = DriveApp.getFileById(meta.fileId);
    return Object.assign(meta, { kind: "csv", sheet: "", url: file.getUrl(), csv: file.getBlob().getDataAsString() });
}

/** One table per sheet that is not hidden, named "<file> / <sheet>" when there are several. */
function readSheets_(meta) {
    const book = SpreadsheetApp.openById(meta.fileId);
    const sheets = book.getSheets().filter((s) => !s.isSheetHidden());
    return sheets.map((s) => Object.assign({}, meta, {
        name: sheets.length > 1 ? meta.name + " / " + s.getName() : meta.name,
        kind: "sheet",
        sheet: s.getName(),
        url: book.getUrl() + "#gid=" + s.getSheetId(),
        rows: s.getDataRange().getDisplayValues(),
    }));
}
