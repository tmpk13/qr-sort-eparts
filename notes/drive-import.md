# Drive import

## Drive import through a Worker

- **Drive import through a Worker**: the Workspace may forbid "Anyone" web apps, and a domain-only
  deployment answers a cross-site fetch with a login redirect, so the page cannot fetch from Apps
  Script at all. The script therefore sends instead of answering: a timer runs `push()`, which POSTs
  to a Cloudflare Worker with `UrlFetchApp` (which, unlike `doGet`, can set headers). qr-sort GETs
  the latest copy. Rejected: embedding qr-sort in an HtmlService page (no camera there, storage
  partitioned under google.com) and a popup handing data back with `postMessage` (no Google sign-in
  inside the Android app's WebView).
- **Send only on change**: listing a folder is cheap, reading every sheet is not. The script lists
  first and hashes each file's id, name and last-updated time (a shortcut's target's), plus the
  settings and the Worker URL, and reads and sends only when the hash differs from the last one
  sent, or a day has passed (a Worker that lost its copy gets it back). The hash is stored only
  after a 200, so a failed send is tried again on the next run. A script lock skips a run while
  another is still sending.
- **Two secrets**: `PUSH_SECRET` (script to Worker) replaces the copy, and `READ_TOKEN` (qr-sort)
  reads it, so a token taken off a phone cannot overwrite anything. Both go in the Authorization
  header and are compared by SHA-256 digest. An unset secret refuses everyone, so an empty bearer
  never matches it.
- **CORS `*` on the Worker**: qr-sort runs from localhost, a LAN address and the Android app's own
  origin; the bearer token is the guard and no cookies are sent. `Authorization` has to be named in
  Allow-Headers, since a wildcard there does not cover it.
- **KV, not R2**: one snapshot, up to 25 MiB, rarely written; KV needs no payment method on the
  account and R2 does. Reads can lag a write by up to about a minute at other locations, which a
  15-minute timer does not notice. Wrangler 4.151 creates the namespace on the first deploy, so
  `wrangler.toml` holds no id.
- **Worker in TypeScript**: it is a few routes of standard Request/Response code that the app's bun
  tests import directly, also to run the whole chain (script, Worker, import) in one test. Wrangler
  sits in `worker/`'s own package so the app's install stays small.
- **workerd and named exports**: the Worker's main module may export only handlers. workerd takes
  every named export as an entrypoint and refuses to start on a constant ("Incorrect type for map
  entry"), while bun tests and `wrangler deploy --dry-run` pass. `mise run worker-test` runs it in
  workerd through Miniflare to catch that. Miniflare 5 takes a new options shape
  (`convertV4MiniflareOptions` keeps the old one), and under Bun `dispatchFetch` ignores its undici
  dispatcher, so the test fetches the URL from `mf.ready`.

## Drive script and import mapping

- **Cells from the script, mapping in the app**: the script returns CSV text and each visible
  sheet's display values (part numbers keep leading zeros, quantities may read "1,000"); CSV
  parsing and heading matching happen in `importer.ts`, where they are tested. `Utilities.parseCsv`
  is not used.
- **Drive script setup**: one file, settings as constants at its top, the push secret in the script
  properties. A project cannot add JSON files, only edit its hidden manifest, so the script avoids
  needing one: DriveApp instead of the Drive advanced service (which the manifest or the Services
  panel would have to turn on), and the narrow scopes (read-only Drive and Sheets, external
  requests, triggers) left as an optional manifest edit. DriveApp reaches shared drives by folder id; a
  shared drive's top folder has the drive's own id, which is how a folder (or a shortcut's target)
  is checked to be inside DRIVE_ID: by walking up its parents. Shortcuts out of the drive are not
  followed, since anyone who can add a file to the folder could otherwise expose any file the
  script's owner can read. Folders are read once each, so a shortcut back up the tree cannot loop.
- **Import keys**: a row's key hashes what identifies the bag (part numbers, name, code, date code,
  lot, created), not its count, place or notes, plus the row's occurrence number among rows with the
  same identity across the whole source (`drive:<folder>`, `file:<name>`). Importing again adds only
  new rows; a count corrected or a row moved to another tab is not a new bag, while a part number
  corrected is (the old record stays). Row-number keys were rejected: inserting one row would shift
  every key after it.
- **Places on import**: "Bag 3" means bag-3, the printed label, and is made with that number while
  it is free (the counter is moved past it), so a CSV export restored into an empty browser keeps
  its label numbers. Names match ignoring case, inside the box (shelf) the row names, else anywhere.
  The bag named after a file is looked for only in the row's own box, or in no box, so rows naming
  no box never land in another box's copy of it.
