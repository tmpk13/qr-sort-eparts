# qr-sort

Sorts parts into bags, bags into boxes, boxes onto shelves, and finds them again. Runs in the
browser: the camera reads the Data Matrix on DigiKey bags (Mouser and LCSC codes, rows of 1D
barcodes, and as a fallback the label's printed text), items are
stored in the browser's own database with an optional photo, and bags and boxes get QR labels from
the Supvan thermal printer through [tprint](../thermal-printer). To retrieve something, the camera
reads the box labels on the shelf and points left or right until the right box is in view. On
Android it also comes as an app that prints from the phone itself.

## Setup

```sh
mise run install          # bun install
mise run build            # bundles the app into dist/
mise run serve            # http://localhost:8790/ with the printer over USB
mise run serve-bt         # the same, printer over Bluetooth
mise run cert && mise run serve-tls   # HTTPS on the LAN so a phone's camera works
mise run fw-flash         # optional status LED: flash the RP2040 held in BOOTSEL mode
```

The bridge (`bridge.py`) serves `dist/` and prints through `~/thermal-printer/tprint.py`
(`--tprint` or `TPRINT` to point elsewhere). The app itself needs only a static server; without
the bridge, labels download as PNG files for `tprint.py -i`. Cameras only work on `localhost` or
HTTPS, hence `serve-tls` for phones.

## Phone app (Android)

```sh
mise run apk          # android/build/qr-sort.apk; needs ANDROID_HOME (build-tools 34, android-33), a JDK
mise run apk-install  # adb install -r
mise run apk-check    # install, then check camera, decoder, text reader, api from inside the WebView
                      # (ANDROID_SERIAL=... picks a device; PRINT=1 also prints a test label)
```

The same app in a WebView, its files inside the APK, printing straight from the phone over
Bluetooth: no computer, no certificate, and offline except for the Drive import. Allow "Nearby
devices" and the camera on first start. The printer is found by its name (`T0...`, paired or not)
and remembered. Android 8 or newer. The app keeps its own records, apart from any browser's; a
backup (Settings) moves them, without photos. The printer protocol is compiled in from the
thermal-printer checkout next to `tprint.py` (`TPRINT` to point elsewhere).

## Use

- **Inventory**: pick or make the bag being filled, start the camera, hold each bag in view. With
  auto scan on, a bag is captured once it has settled in the frame and the next one only after it
  has been taken away. Auto save stores it at once; otherwise the parsed fields appear for checking.
  A big sign over the picture says what happened: green saved, orange "already counted", magenta
  saved unidentified with a code, violet saved unidentified with no code. Scanning a bag label
  switches to that bag, scanning a box label puts the current bag in that box. "Retake last" takes
  the photo of the bag saved last again. "Add by hand" is for a bag with no code that reads: take
  its photo there and fill in what is known. "Scan a photo" reads a picture instead of the camera
  (opening "Add by hand" with it when nothing in it reads); the slider zooms.
- **One record per bag**: every bag scanned is a record of its own, even for a part already in the
  box; the same label scanned twice in a box is counted once. Items show a short id (`I-12`) and
  their value (`10k`, `100nF`), read from common resistor and capacitor part numbers and editable.
- **Batch mode**: scans collect in a batch (date, time, random code) instead of a bag; "Put batch in
  bag" files them, "Clear batch" drops the batch and keeps the items.
- **Unidentified**: a code without a part number, or a bag added with only a photo, is saved where
  it was scanned like any other, flagged unidentified. Moving it, or its bag, keeps the flag; a part
  number or a name clears it. Browse also lists them all, codes and photos apart.
- **Marker count**: write the current count on a bag with a colored marker. In Settings, click the
  writing in a picture to pick the color and tune the sliders until the second picture shows only
  the writing; with "Read marker count" on, each saved bag's count is read from its photo.
- **Read text**: with no code in view for a while, the label's printed text is read; reads below the
  confidence set in Settings are not used.
- **Find**: search by part number, name, type, bag or box. Pick a result, point the camera at the
  shelf: an arrow says how many boxes left or right, a check mark means this box (or this bag).
  Without a target, pointing at a label lists what is in it.
- **Browse**: shelves, boxes (numbered left to right) and bags as a tree; edit names and places,
  print labels, open items. Items sort as scanned or by type then value, in each bag and in a box's
  "All parts" list. "Not placed" collects anything without a home. Edit mode selects with click and
  shift-click and moves items to a bag, bags to a box, boxes to a shelf. Export CSV.
- **Import**: in Settings, every CSV file and Google Sheet in a Drive folder (through the Drive
  script and Worker below), or one CSV file. Columns are matched by heading: qr-sort's own CSV and distributor
  order exports; other columns go in the notes. Rows go in the bag, box and shelf they name
  ("Bag 3", "Bag 3: Resistors" or a name), made when missing, else in a bag named after their file.
  Importing again adds only new rows.
- **Settings**: the toggles, text confidence, the marker color, the status LED, the bridge URL and
  label size, the camera, imports, backups, CSV.

## Import from Google Drive

`drive/Code.gs` is an Apps Script that reads every CSV file and Google Sheet in one folder of a
shared drive and, every 15 minutes when something in it changed, sends the cells to a Cloudflare
Worker (`worker/`). "Import from Drive" reads the latest copy from the Worker. The script is not
deployed, so a domain that forbids "Anyone" web apps does not matter. Setup:

1. Worker: `mise run worker-install`, then `cd worker && bun x wrangler login` once.
   `mise run worker-deploy` prints the Worker's URL. `mise run worker-secrets` prints `PUSH_SECRET`
   and `READ_TOKEN`.
2. Script: at script.google.com, a new project. Paste `drive/Code.gs` as Code.gs and fill in
   `DRIVE_ID`, `FOLDER_ID` (the last part of each one's URL; `RECURSIVE = true` for subfolders) and
   `WORKER_URL`. Add `PUSH_SECRET` under Project Settings > Script properties. `checkFolder` shows
   what is read; `startPushing` grants access, sends once and starts the timer.
3. qr-sort: Settings > Import takes the Worker URL and the read token.
   `mise run drive-check <url> <token>` asks the same from a terminal.

A copy of the folder lives in the Worker. The read token is the only guard on that copy; replace it
with `mise run worker-secrets read`. The push secret only lets the script replace the copy.
Shortcuts out of the shared drive are not followed.

## Status LED (optional)

A Raspberry Pi Pico with an RGB LED on GP2 (red), GP3 (green), GP4 (blue), a resistor per color and
the common cathode to GND (common anode: to 3V3, and `ACTIVE_LOW = true` in
`firmware/src/main.rs`). Hold BOOTSEL while plugging it in, then `mise run fw-flash`. It shows dim
white for 200 ms at power-up. The bridge finds it by USB id 1209:0001 (`--led /dev/ttyACM0` to name
a port, `--no-led` to skip it; the user needs the `dialout` group). Without it nothing changes.

## Architecture

```mermaid
classDiagram
    class App { tabs }
    class InventoryView
    class FindView
    class BrowseView
    class SettingsView
    class CameraPanel { video + overlay }
    class Camera { start() frame() snapshot() }
    class Scanner { decode loop }
    class Decoder { worker client }
    class DecodeWorker { zxing-wasm readBarcodes() }
    class AutoCapture { feed(code, now) }
    class parse { parseCode() guessType() }
    class value { valueFromPartNumber() valueNumber() }
    class marker { isolate() readMarkerCount() }
    class MarkerPanel { pick color, preview }
    class model { guide() search() qrPayload() }
    class Store { data, mutations }
    class Db { IndexedDB via idb }
    class label { renderLabel() }
    class printer { printerInfo() printPng() }
    class Bridge { bridge.py: static files, /api/printer, /api/print, /api/led }
    class tprint { UsbPrinter BtPrinter print_image() }
    class ocr { readText() readDigits() tesseract.js }
    class led { ledSteady() ledFlash() }
    class LedLink { pyserial, 1209:0001 }
    class Firmware { RP2040 CDC-ACM, PWM GP2-4 }
    class csv { toCsv() }
    class ImportPanel
    class importer { parseCsv() tableRows() importTables() fetchDrive() }
    class DriveScript { drive/Code.gs: push() on a timer }
    class DriveWorker { worker/: /api/drive, KV snapshot }
    class selection { editRows() selectRows() }
    class nav { goTo() takeFocus() }
    App --> InventoryView
    App --> FindView
    App --> BrowseView
    App --> SettingsView
    InventoryView --> CameraPanel
    FindView --> CameraPanel
    InventoryView --> AutoCapture
    InventoryView --> parse
    InventoryView --> ocr
    InventoryView --> marker
    InventoryView --> value
    SettingsView --> MarkerPanel
    MarkerPanel --> marker
    BrowseView --> marker : read count
    marker --> ocr : digits
    model --> value : sort by value
    InventoryView --> led
    FindView --> led
    FindView --> nav : open in Browse
    BrowseView --> selection
    BrowseView --> csv
    SettingsView --> ImportPanel
    ImportPanel --> importer
    importer --> Store : importRows()
    importer --> DriveWorker : GET /api/drive, read token
    DriveScript --> DriveWorker : POST /api/drive when changed, push secret
    led --> Bridge : POST /api/led
    Bridge --> LedLink
    LedLink --> Firmware : color lines
    FindView --> model
    CameraPanel --> Camera
    CameraPanel --> Scanner
    Scanner --> Decoder
    Decoder --> DecodeWorker : ImageData
    InventoryView --> Store
    BrowseView --> Store
    Store --> Db
    BrowseView --> label
    label --> printer : PNG
    printer --> Bridge : HTTP
    Bridge --> tprint
    class MainActivity { android: WebView, assets, camera, file pickers }
    class Api { android: /api/printer /api/print /api/led }
    class Labels { fit() as the bridge fits }
    class Bluetooth { connect() saved, paired, discovered }
    class BtPrinter { tprint's Java port, from thermal-printer }
    printer --> MainActivity : in the app, /api/* answered in the WebView
    printer --> Api : QrSortNative.stage(png), then POST names its token
    MainActivity --> Api
    Api --> Labels
    Api --> Bluetooth
    Bluetooth --> BtPrinter : RFCOMM
```

## Tests

```sh
mise run test     # bun unit tests (parser, values, marker, model, auto capture, labels, store, decoder, CSV,
                  # import, the Drive script on stand-in services, the Drive Worker, printing) + pytest for the bridge and
                  # the Android app's Java on the JVM
mise run e2e      # the built app in Chromium with a fake camera showing bag codes, also as the app's WebView sees it
mise run fw-test  # the LED firmware's line protocol, on this machine
mise run worker-test  # the Drive Worker in workerd itself, through Miniflare
```
