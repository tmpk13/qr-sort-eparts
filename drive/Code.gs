// qr-sort Drive import: a web app that reads every CSV file and Google Sheet in one folder of a
// shared drive and answers with their cells as JSON, for qr-sort's "Import from Drive". What it
// reads is set here, below; a request only carries the token.
//
// Setup, in an Apps Script project (script.google.com) of an account that can read the folder:
//   1. Paste this file as Code.gs and fill in DRIVE_ID and FOLDER_ID below. Nothing else is
//      needed in the project.
//   2. Run makeToken from the editor once. It asks for the permissions, stores a random TOKEN in
//      the script properties and logs it. Run checkFolder to see what qr-sort will get.
//   3. Deploy > New deployment > Web app: execute as Me, access Anyone. Give qr-sort the /exec URL
//      and the token. After editing this file, Deploy > Manage deployments > edit > New version
//      keeps the same URL.
//
// Apps Script works out the permissions to ask for from the code, and may ask for full Drive and
// Sheets access although this script only reads. For read-only access, tick "Show appsscript.json
// manifest file in editor" in Project Settings and add this entry to that manifest before step 2:
//   "oauthScopes": ["https://www.googleapis.com/auth/drive.readonly",
//                   "https://www.googleapis.com/auth/spreadsheets.readonly"]
//
// GET <exec URL>?token=<TOKEN>
//   {"ok": true, "folder": "<id>", "read": "<ISO time>",
//    "tables": [{"name", "file", "fileId", "kind": "csv" | "sheet", "sheet", "modified", "url",
//                "csv": "<file text>" (CSV files) or "rows": [["cell", ...], ...] (sheets, as shown)}],
//    "errors": [{"file", "fileId", "error"}],    files that could not be read
//    "ignored": ["<name>", ...]}                  other files in the folder
//   {"ok": false, "error": "..."}                 a wrong or missing token, a folder it cannot read
//
// Access "Anyone" is what lets a page on another site read the answer (Apps Script sends it with
// Access-Control-Allow-Origin: *, but only to requests without a Google login). The token is what
// keeps the folder private, so keep the URL and the token together like a password.

// The shared drive: the last part of its URL with its top level open
// (drive.google.com/drive/folders/<id>). The folder must be in it, and shortcuts to anything outside
// it are not followed. Empty: FOLDER_ID may be any folder the account can read, shortcuts included.
const DRIVE_ID = "";
// The folder to read: the last part of its URL. Empty: the shared drive's top level.
const FOLDER_ID = "";
// Also read the folder's subfolders, and folders it has shortcuts to.
const RECURSIVE = false;

const SHEET_TYPE = "application/vnd.google-apps.spreadsheet";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const SHORTCUT_TYPE = "application/vnd.google-apps.shortcut";
const CSV_TYPES = ["text/csv", "text/comma-separated-values", "application/csv"];

function doGet(e) {
    const answer = answer_((e && e.parameter) || {});
    return ContentService.createTextOutput(JSON.stringify(answer)).setMimeType(ContentService.MimeType.JSON);
}

/** Stores a new random TOKEN and logs it; running it again replaces the old one. */
function makeToken() {
    const token = Utilities.getUuid().replace(/-/g, "");
    PropertiesService.getScriptProperties().setProperty("TOKEN", token);
    Logger.log("TOKEN = " + token);
    return token;
}

/** Logs what the web app would answer: each table with its row count, then the problems. */
function checkFolder() {
    const r = answer_({ token: PropertiesService.getScriptProperties().getProperty("TOKEN") });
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

function answer_(params) {
    try {
        const token = (PropertiesService.getScriptProperties().getProperty("TOKEN") || "").trim();
        if (!token) {
            throw new Error("TOKEN is not set; run makeToken in the script editor");
        }
        if (String(params.token || "") !== token) {
            throw new Error("wrong or missing token");
        }
        const folderId = FOLDER_ID.trim() || DRIVE_ID.trim();
        if (!folderId) {
            throw new Error("DRIVE_ID and FOLDER_ID are empty; set them at the top of Code.gs");
        }
        const folder = DriveApp.getFolderById(folderId);
        if (!inDrive_(folder)) {
            throw new Error("FOLDER_ID is not in the shared drive DRIVE_ID");
        }
        const out = { ok: true, folder: folderId, read: new Date().toISOString(), tables: [], errors: [], ignored: [] };
        readFolder_(folder, "", out, new Set());
        return out;
    } catch (err) {
        return { ok: false, error: err.message };
    }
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

/**
 * The folder's files by name, shortcuts read as what they point to; when recursive, then its
 * subfolders, then folders it has shortcuts to. A folder is read once, so a shortcut back up the
 * tree ends there.
 */
function readFolder_(folder, path, out, seen) {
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
            if (shortcut && !inDrive_(DriveApp.getFileById(id))) {
                throw new Error("a shortcut out of the shared drive; not followed");
            }
            const meta = { name: name, file: f.getName(), fileId: id, modified: f.getLastUpdated().toISOString() };
            out.tables.push(...(type === SHEET_TYPE ? readSheets_(meta) : [readCsv_(meta)]));
        } catch (err) {
            out.errors.push({ file: name, fileId: id, error: err.message });
        }
    }
    if (!RECURSIVE) {
        return;
    }
    for (const sub of children_(folder.getFolders())) {
        readFolder_(sub, path + sub.getName() + "/", out, seen);
    }
    for (const link of linked) {
        try {
            const target = DriveApp.getFolderById(link.id);
            if (!inDrive_(target)) {
                throw new Error("a shortcut out of the shared drive; not followed");
            }
            readFolder_(target, link.name + "/", out, seen);
        } catch (err) {
            out.errors.push({ file: link.name, fileId: link.id, error: err.message });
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
