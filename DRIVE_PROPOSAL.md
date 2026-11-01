# Drive import: proposal

Decision (2026-10-31): Option B, built in `drive/Code.gs` and `worker/`. The README has the setup.

## Starting point

The current import fetches the script's `/exec` URL from qr-sort's own page. That only works with
an "Anyone" deployment plus a token. Assumption: the Workspace won't allow "Anyone", so the script
has to be "Anyone within <domain>" (or "Only myself"). A deployment limited to the domain answers a
fetch from another site with a login redirect. Its page therefore has to be opened in its own tab
or window by someone signed in to Google.

## Recommendation: turn the iframe idea around

qr-sort opens the script's page in a small popup. That page reads the folder through
`google.script.run`, sends the tables back to qr-sort with `postMessage` and closes. qr-sort stays
the top page, so it keeps its own database, the camera and the bridge. The script no longer needs
a token or an "Anyone" deployment. `importTables` and the `Table` shape stay as they are.

```mermaid
sequenceDiagram
    participant Q as qr-sort (top page)
    participant P as popup: script page
    participant S as Apps Script server
    Q->>P: window.open(exec?origin=..&nonce=..) on the button click
    Note over P: Google sign-in if needed (same window)
    P->>S: google.script.run.tables()
    S-->>P: answer (same JSON as today)
    P->>Q: top.opener.postMessage(answer, allowlisted origin)
    Q->>Q: check origin, source.top == popup, nonce
    Q->>Q: importTables(...)
    Q->>P: close()
```

If no opener can be reached, the same page shows a "Download for qr-sort" button. This happens in
the Android app, when a popup blocker steps in, or if the opener link is lost. The download is a
JSON file that qr-sort imports like a CSV file.

## Why not put qr-sort in an iframe inside the script page

- **No camera.** Apps Script pages currently fail camera requests with "Permissions policy violation:
  camera is not allowed in this document". Google's outer frames don't pass the camera permission
  down, so an iframe inside them can't get it either.
- **Separate storage.** Browsers partition the storage of embedded frames by the top site. An
  embedded qr-sort gets its own empty IndexedDB under google.com, so imports land in a database
  that qr-sort opened normally never sees.
- **No printing.** Since Chrome 142, a request to the localhost bridge needs the local-network
  permission. Every parent frame has to delegate that permission, and Google's frames don't.

## Why not an Apps Script parts editor as the main path

- **No camera here either.** The editor could show a QR code but not read one, so scanning still
  happens in qr-sort.
- **Two databases.** Bags, boxes and shelves are assigned in qr-sort. Editing location and
  quantity in the sheets creates a second copy that has to be kept in sync. Writing back by row
  number goes to the wrong row as soon as someone sorts or inserts rows, and CSV files in the
  folder can't be edited in place.
- **Duplicated work.** It rebuilds qr-sort's Find and Browse views in Apps Script.

What it does well is give teammates a read-only answer to "where is it". If that is wanted, the
popup can carry data the other way too. qr-sort would send its CSV export, and the script would
write it to an "inventory" sheet in the folder. Teammates can then search that sheet in Sheets,
with no custom editor.

## Cloudflare

- **Not needed for the import.** `http://localhost:8790` works as the opener origin.
- **Pages (optional).** Gives a trusted HTTPS origin, so phone browsers get the camera without the
  self-signed certificate, a service worker can make the app work offline, and the script has one
  origin to allowlist. The cost: printing from the hosted page to the local bridge needs
  `--cors-origin` and Chrome's "apps on this device" permission (Chrome 142+).
- **Workers + D1 + Access (later, if needed).** This is the right tool if several people or devices
  have to share and edit one inventory, which is the real version of the parts-editor idea. It
  also covers the "API for item query" TODO. Access would sit in front with the Workspace login.
  It is a bigger change: qr-sort goes from keeping its records in the browser to syncing them with
  a server.
- **Timed push.** The script can send the folder to a Worker on a timer. See Option B below.

## Option B: the script pushes to Cloudflare on a timer

With this option the script needs no web app deployment at all.

1. **Trigger.** A time-driven trigger runs `push()` every 5 to 15 minutes.
2. **Change check.** `push()` lists the folder and compares each file's id and last-updated time
   with a fingerprint kept in the script properties. If nothing changed, it stops there, without
   reading any file contents.
3. **Send.** Otherwise it builds today's answer (the same JSON) and POSTs it to the Worker with
   `UrlFetchApp`, using `Authorization: Bearer <PUSH_SECRET>`. Apps Script can set headers on
   requests it sends, though `doGet` can't read them on requests it receives.
4. **Store.** The Worker checks the secret and stores the snapshot in R2, then serves it at
   `GET /api/drive`. KV would also work: values go up to 25 MiB and take about 60 s to propagate.
5. **Read.** qr-sort fetches the snapshot.
   - **Browser:** qr-sort hosted on Pages behind Access (Workspace login) fetches it from its own
     origin, so no CORS is involved.
   - **Android app:** sends an Access service token (an id and a secret, entered once in Settings).
     Access has to let the CORS preflight through to the Worker.

**Quotas (Workspace):** 100,000 URL fetches a day, 6 h of trigger runtime a day, 6 min per run and
50 MB per POST. A 15-minute trigger that usually stops at the fingerprint check stays far below all
of them.

**Compared with the popup.**

Gains:

- It works the same in browsers, phone browsers and the Android app, with no Google sign-in inside
  qr-sort, no popup and no risk of losing the opener link.
- The data stays current without anyone opening the script.
- The Worker is the start of phase 2: D1 can be added next to the snapshot.

Costs:

- A copy of the org's data lives on Cloudflare, and the org may need to approve that.
- The "connect to an external service" permission (`script.external_request`) can be restricted
  by an admin.
- The trigger runs as the person who created it. It stops if their account goes away, and its
  failures are emailed to them.
- There is more to run: the Worker, two secrets and the Access setup.

**Which one:** choose Option B if the org accepts a copy on Cloudflare; it is the better experience
everywhere. Choose the popup if the data has to stay inside Google.

## Android app

Google blocks sign-in inside WebViews, so the popup can't run in the app. The app opens the script
URL in the phone's browser instead. There the page has no opener and shows the download button
(Apps Script frames are allowed to download). The app then imports the file through its existing
file picker.

## Security

- **Access control.** Access comes from Google sign-in, the deployment's access setting and Drive's
  own permissions. Nothing secret is kept in qr-sort's settings.
- **Allowlisted origins.** The script posts only to origins listed in an `ORIGINS` constant, through
  `postMessage`'s target origin. Without that list, any site an org member visits could open the
  page in a popup and receive the folder's contents.
- **Checks in qr-sort.** qr-sort accepts a message only if all three hold:
  - its origin matches `https://*-script.googleusercontent.com`;
  - its `source.top` is the window qr-sort opened;
  - it carries the nonce qr-sort sent.
- **Execute as.** Two choices:
  - "User accessing the web app": each person reads with their own Drive access, after a one-time
    consent.
  - "Me": anyone in the domain can read whatever the owner can.

  Prefer the first if everyone who imports is a member of the shared drive.

## Risks (checked 2026-10-31)

- **Opener link.** script.google.com web app pages send no COOP header. Google's sign-in page sends
  `Cross-Origin-Opener-Policy: same-origin` in report-only mode. If Google starts enforcing it, an
  import that has to go through sign-in loses the opener. Clicking again, or the download, covers
  that.
- **Several Google accounts.** When several accounts are signed in, `google.script.run` can run as
  the wrong one. The `/a/macros/<domain>/s/<id>/exec` form of the URL helps.
- **Popup blockers.** `window.open` has to run directly in the button's click handler.

## Changes for phase 1 (about a day)

- **`drive/Code.gs`:** `doGet` serves the page; `answer_` becomes the function the page calls;
  `TOKEN` and `makeToken` go away; add `ORIGINS` and the download button.
- **`src/importer.ts`:** `fetchDrive` becomes the popup handshake and returns the same `DriveReply`;
  add a parser for the downloaded JSON file.
- **`src/views/import.tsx`, `src/settings.ts`:** drop the token field.
- **`android/.../MainActivity.java`:** open URLs outside the app in the phone's browser.
- **Tests:**
  - the page on stand-in services;
  - the handshake against a fake popup;
  - an e2e run with a local fake script page.
- **Docs:** README setup, NOTES, and the architecture diagram.

## To confirm

1. Is the reason for the change that "Anyone" deployments aren't allowed?
2. Does anyone besides you need to search or edit the inventory? If yes, plan phase 2 around
   Workers + D1 instead of Sheets.
3. May a copy of the folder's contents be kept on Cloudflare? If yes, choose Option B.
