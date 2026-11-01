# Notes

## Printing bridge

- **Printing through tprint, not WebHID**: the printer protocol already lives in
  `~/thermal-printer/tprint.py` (USB HID and Bluetooth RFCOMM, LZMA blocks). A Python bridge
  imports that file and exposes `/api/printer` and `/api/print`; the browser renders the whole
  label itself at 8 dots per mm so the preview is the print. The bridge fits the PNG onto whatever
  label is loaded (shrink only, centered) and clamps the width to the 48 mm head like tprint does.
  Web Bluetooth cannot do RFCOMM and WebHID would mean porting the LZMA framing, so the bridge is
  the one thing that is not "in the browser".
- **Printer opened per job**: tprint's printer classes have no close method; the bridge closes the
  hidraw fd or the socket itself after each job, under a lock, so a stuck job cannot wedge the
  server and the status call always reflects the printer as it is now.
- **Same-origin printing**: the bridge serves the app, so no CORS is needed. A page from another
  origin can print only with `--cors-origin`; POSTs with a foreign `Origin` get 403, since a
  browser sends simple POSTs cross-origin without asking.
- **Port 8790**: 8787 was already taken by another local service here.

## Reading bag codes

- **Decoding**: zxing-wasm (zxing-cpp) reads Data Matrix far better than the pure JS readers on
  photos of small bag codes. It runs in a Web Worker with the frame's pixel buffer transferred, at
  most ten frames a second, so the page stays responsive on a phone. The wasm file is copied into
  dist/ and located relative to the worker script, so the app works offline.
- **DigiKey codes**: ISO 15434 format "06" with MH10.8.2 data identifiers between GS characters.
  Older labels carry the DigiKey part number in `P`; newer ones put a customer part number in `P`
  and the DigiKey number in `30P`. zxing in its default HRI text mode spells the separators as
  `{GS}`; the worker asks for `Plain` text and the parser accepts both spellings.
- **Type guessing**: a short table of part number families gives a first guess; the type the user
  picks is remembered per family key (leading letters plus one digit, `RC0`, `STM3`, `1N4`) and
  wins over the table next time.

## Auto capture and the overlay

- **Auto capture**: one capture per bag. A code must be seen in two consecutive frames (settle),
  then the same code is ignored until the frame has shown no code for 1.5 s (release). A different
  code captures at once; the same bag removed and shown again captures again, which is right for
  two identical bags.

```mermaid
gantt
    title Auto capture over one bag swap
    dateFormat ss
    axisFormat %S s
    section Camera
    bag A in frame        :a1, 00, 4s
    empty                 :a2, after a1, 2s
    bag B in frame        :a3, after a2, 3s
    section Rule
    settling (2 frames)   :s1, 00, 1s
    held, A ignored       :h1, after s1, 3s
    release wait 1.5 s    :r1, after a1, 2s
    settling              :s2, after a2, 1s
    held, B ignored       :h2, after s2, 2s
    section Captures
    capture A             :milestone, c1, 01, 0s
    capture B             :milestone, c2, 07, 0s
```

- **Overlay geometry**: the video and the overlay canvas sit in the same box with
  `object-fit: contain`, and the canvas gets the decoded frame's intrinsic size, so code outlines
  land on the picture without any coordinate mapping.

## Label rendering

- **Label text**: drawn with the canvas text API then thresholded to black and white. Thresholding
  keeps letters crisp; letting the printer dither anti-aliased gray gives speckled edges. The QR
  code is drawn module by module at a whole number of dots, with a two module quiet zone, the same
  rule as tprint. "qrsort:bag:7" fits a version 1 symbol.

## Shelf order

- **Shelf order**: boxes carry a position, 1 at the left. Moving a box renumbers both shelves
  1..n in one transaction so there are never gaps or duplicates; the guidance is just the
  difference of two positions.

## Tests

- **Store tests**: run on `fake-indexeddb` under bun, which is enough to cover the transactions.
- **Headless checks**: Firefox's `--screenshot` captures on the load event, before the app's
  asynchronous database open resolves, so it only shows the page background. Playwright's
  Chromium is used instead, with a Y4M clip as a fake camera (`--use-file-for-fake-video-capture`),
  which exercises the real camera, worker and capture path. Playwright's own downloader fails
  under bun with `ERR_TLS_CERT_ALTNAME_INVALID`; the zips from its `--dry-run` URLs unpacked into
  `~/.cache/ms-playwright/<name>/` with an `INSTALLATION_COMPLETE` marker work.

## Records

- **One record per bag**: an earlier version kept one record per part number per box and summed
  the quantities of later bags into it. That hid how many bags there were and what each held, so
  every bag is now a record of its own. What stays is the rescan check: a new record whose label
  (its raw code, or a code an earlier version summed in, kept in `merged`) is already recorded in
  the same place (the box, else the bag, else the batch, else "loose") is not saved again ("already
  counted"); autofocus hunting and a bag shown twice would otherwise double it. Moving items never
  combines them. Records summed by the earlier version keep their totals; their labels' own
  quantities are still in `raw` and `merged` if they ever need splitting.
- **Bag quantity vs count**: `qty` is what the label said, `count` the number on hand, starting
  equal. Older records get `count = qty` when read.
- **Item numbers**: items keep their UUID key; `seq` is the short id shown as `I-12`, from an "item"
  counter. Database version 2 numbers existing items in creation order inside the upgrade
  transaction; restoring a version 1 backup does the same after the highest number present.
- **Unidentified is a flag**: keeping unidentified scans out of the bag being filled lost track of
  where those bags went, so they are now saved where they were scanned and carry an "unidentified"
  entry in `flags`. The store sets it on a new record with neither a part number nor a name, and
  clears it when one appears; moving the record, or its bag, never touches it. That rule lives in
  the store's `put`, so the draft, the item dialog and edit mode cannot disagree. The kind is
  derived: with a raw code it is an unidentified code (magenta), without one a bag added with a
  photo (violet). Records from before flags get the flag from their source ("unknown" or "photo")
  when read. Browse lists them in their bags and also in two lists of their own.
- **No automatic photo**: without a code there is nothing to tell a bag in view from an empty
  table, so a bag with no code is added by hand, where the form can take the camera's picture or a
  chosen one. A by-hand record with no code, no photo, no part number and no name is refused, as
  nothing could identify it later. A picture chosen with "Scan a photo" in which nothing reads opens
  that form with it rather than saving it, since it may just be a bad shot.
- **Backups and photos**: backups leave photos out, so a bag added with only a photo comes back
  from a restore with nothing to identify it by. Identify those before relying on a backup.

```mermaid
stateDiagram-v2
    [*] --> Code: code, no part number
    [*] --> Photo: added by hand, photo only
    [*] --> Item: code with a part number, or a name given
    Code --> Code: moved, or its bag moved
    Photo --> Photo: moved, or its bag moved
    Code --> Item: part number or name
    Photo --> Item: part number or name
```

## Values and sorting

- **Values**: none of the bag codes carry the component value, so it is read from the part number
  for the common resistor and capacitor families (Yageo RC/CC, Vishay CRCW, Panasonic ERJ/ECJ,
  Stackpole, KOA, Bourns, UniOhm, TDK, KEMET, Samsung CL, Murata GRM, AVX) and from a label
  description ("RES 10K OHM", "CAP CER 0.1UF"), where the word in front picks the unit so an
  inductor's resistance is not taken for its value. TDK's pattern is tried before KEMET's: KEMET's
  shape also matches TDK numbers, reading the dielectric "X7R" as the value 7.1 pF. Values are
  written with an engineering prefix ("4.7k", "100R", "100nF", "2200uF"), parsed back to numbers
  for sorting, and filled in once for older records; a value cleared by hand stays cleared.
- **Sorting by type**: types in the order of the type list (passives first), ones typed in by hand
  after, none last; then value by size; then name, with unidentified records last. A box's
  "All parts" list is drawn only while open, so its photos are not loaded twice for every box.

## Marker count

- **Marker count**: the count written on a bag in a colored marker is read by keeping pixels of
  the picked color (hue within a range, a saturation floor, a brightness band, at a working size of
  1000 pixels), dropping ink areas too small to be writing, cutting the rest out black on white and
  reading digits. Tesseract misread a clean bold "52" about 106 px tall as "92" at 72% and found
  nothing in sparse-text mode (PSM 11) in a tight crop, while the same digits scaled to about 40 px
  read correctly at 96%: so the cut-out is scaled to 40 px of ink height and read as one block
  (PSM 6). The default minimum confidence is 70 for that reason. Black ink cannot be told from the
  printed label, so a colored marker is needed. The digit read shares the text reader's worker:
  tesseract.js applies parameters given to `recognize` for that job only.

## 1D barcodes and DigiKey references

- **1D barcodes**: only data-identifier fields count (1P, 30P, P, Q, 9D, 1T, 4L, K..., 1V), joined
  across the codes in one frame into an ISO 15434 message, and only when they name a part: 1P/30P,
  a P ending in -ND, or P with Q. Without that, a plain part number like "PIC16F84A" would read as
  P + "IC16F84A", and EAN/UPC product codes would flood the unidentified list. Auto capture keys a
  1D row by its part, so a frame that reads one more barcode of the label is still the same bag.
- **DigiKey customer references**: a DigiKey label without 30P whose P does not end in -ND carries
  the buyer's reference there ("U7", "PROTOCARD" in real data), not a DigiKey number; it goes to the
  notes, not the vendor PN.

## Looking closer and zoom

- **Looking closer**: zxing is asked to return symbols it found but could not decode
  (`returnErrors`). Their bounds, widened 40%, are cut from the full-resolution video (the decoded
  frame is scaled to 1280 wide), enlarged to about 800 px and decoded again inverted, denoised and
  with the global histogram binarizer. After four frames like that, an ImageCapture still is taken
  (where the browser has it, at most every 2.5 s). The camera is asked for 1920x1080. Unread codes
  are outlined dashed orange.

```mermaid
gantt
    title A bag code that will not read at first (10 frames a second)
    dateFormat x
    axisFormat %L ms
    section Frame
    code found, not read        :f1, 0, 500ms
    read                        :f2, after f1, 100ms
    section Decoder
    frame at 1280 wide          :d1, 0, 600ms
    region at full resolution   :d2, 0, 500ms
    still (4th miss on)         :d3, 400, 100ms
    section Sign and LED
    cyan: code in view          :l1, 0, 500ms
    green: saved                :l2, after f1, 1500ms
```

- **Zoom**: the camera's own zoom when `getCapabilities().zoom` offers one, else a centered crop:
  frames, regions and photos are cut from the middle 1/zoom of the video, and the video element is
  CSS-scaled by the same factor about its center. The overlay canvas keeps the frame's size with
  `object-fit: contain`, so outlines still land on the code with no mapping.

## Text reading

- **Text reading**: tesseract.js (LSTM engine, English "best_int" data) runs in its own worker,
  loaded on first use from dist/ocr/ (worker, three core builds picked by SIMD support, 3 MB of
  language data), so it works offline and costs nothing until switched on. With code splitting,
  Bun hands a dynamically imported CommonJS package over as its default export only, so the named
  `createWorker` was undefined until taken from `default`. A read's confidence is the lowest line
  confidence among the lines the fields came from; below the threshold an automatic read is
  dropped and a manual one opens for checking. A read is ignored if a code turned up meanwhile.
  `NOMINIFY=1 bun run build.ts` keeps names readable when a bundle error needs a stack.

## Auto capture across restarts

- **Auto capture across restarts**: the "held" code survived stopping the camera, so after
  switching bags the same bag never captured again. Starting the camera and changing the bag or
  batch now reset it.

## Status LED

- **Status LED host side**: the app polls `GET /api/led` at most every 10 s until something is
  attached and sends one color at a time, always ending on the newest, since threaded replies can
  arrive out of order.
- **Status LED firmware**: on embassy-rp 0.10 the endpoint read never fails on unplug, so the host
  leaving is taken from embassy-usb `Handler` callbacks (reset, suspend, deconfigured, disabled)
  raised through a `Signal`; DTR falling (port closed) also turns the LED off, so
  `echo '#ff0000' > /dev/ttyACM0` lights it only for an instant (keep the port open, or
  `stty -F /dev/ttyACM0 -hupcl`). Gamma 2 without floats: PWM TOP = 255*255-1 and compare =
  level squared, 255 being always on. Replies are batched under 64 bytes so no zero-length packet
  is needed, and dropped after 100 ms when nobody reads them. The bridge flushes input and sends a
  bare newline on open to clear any partial line. The protocol is a dependency-free lib so
  `fw-test` runs it on the host; `.cargo/config.toml` stays inside firmware/ because its
  `build.target` applies to every crate below it.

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

## Android app

- **Phone printing as an app, not Web Serial**: Chrome on Android (137+) can open Bluetooth RFCOMM
  through Web Serial, but only to a service found by SDP lookup, and thermal-printer's own app
  falls back to raw channel 1 when the SPP lookup fails, so that path is not known to reach this
  printer. The page would also still need serving over HTTPS from somewhere, and a self-signed LAN
  server cannot register a service worker for offline use. The APK needs no computer at all and
  reuses Java that already prints on hardware. Web Bluetooth is BLE only.
- **One copy of the protocol**: `android/build.sh` copies `Raster`, `BtPrinter` and `Bluetooth`
  from the thermal-printer checkout next to `tprint.py` (`TPRINT`, as the bridge uses) and rewrites
  their package line to `qrsort.app`, since their members are package-private. They are tested
  against `tprint.py` there; a rename on that side fails this build loudly.
- **Request bodies in a WebView**: `shouldInterceptRequest` never sees a body. The page hands the
  label PNG to `QrSortNative.stage()` (a token back), then `POST /api/print?density=4&label=<token>`
  without a body is answered on the WebView's request thread once printed, so the reply is the
  bridge's. A JavascriptInterface call blocks the page's script, so staging has its own lock and
  never waits for a print; the printer connection has another (one at a time, like the bridge).
- **Label fitting in Java**: `Labels.fit` follows the bridge's `to_label`: centered, shrink only,
  with the size picked by Pillow's `thumbnail()` rule, then mid-gray threshold. The page renders at
  the printer's label size, and there the dots are identical to the bridge's (JVM test). When it
  does shrink, area averaging plus threshold against Pillow's bicubic plus Floyd-Steinberg differs
  by under 1% of dots on large shapes. Transparent counts as white (Pillow's "L" drops alpha; the
  page's PNGs are opaque).
- **Camera in the WebView**: the app's origin is a secure context, so `getUserMedia` works once
  `onPermissionRequest` grants video capture, which it does only for that origin and only while the
  app holds CAMERA (asked with Bluetooth on first start, else when the page asks; a request arriving
  while a permission dialog is up waits for its answer). The preview plays without a user gesture.
- **Network in the app**: only the Drive import leaves the phone (INTERNET permission); requests to
  other hosts are not intercepted. In the app the bridge URL setting is ignored and hidden, as is the
  LED panel: `/api/led` always says not attached.
- **Separate storage**: the app's IndexedDB is its own, not Chrome's on the same phone; a backup
  moves records between them. Exports go through `QrSortNative.saveFile()` (the system save dialog),
  as a WebView cannot download a blob URL.

## Android device checks

- **Checked on an emulator** (Android 13, WebView 109, older than any updated phone): requests from
  dedicated workers (the decoder's module worker and its wasm, tesseract's worker, engine and
  language data) and bodiless fetch POSTs all reach `shouldInterceptRequest`; the camera opens
  both pre-granted and asked on demand (startup dialog denied, then the page's request raised it
  again). `mise run apk-check` repeats this on whatever adb sees (`ANDROID_SERIAL` picks one).
- **Device check over raw CDP**: Playwright 1.64's `connectOverCDP` hung on WebView 109, so the
  check sends `Runtime.evaluate` over the page's DevTools socket itself (debug builds turn WebView
  debugging on). It writes no records and prints only with `PRINT=1` and a printer that answers.
