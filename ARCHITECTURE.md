# Architecture

The app itself needs only a static server; without the bridge, labels download as PNG files for
`tprint.py -i`.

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
    class PhotoEditor { turn, crop, read count }
    class photo { turnRect() cropPixels() editedPhoto() }
    class CountRun { read every photo, tick, save }
    class model { guide() search() qrPayload() }
    class Store { data, mutations }
    class Db { IndexedDB via idb }
    class label { renderLabel() containerLabel() itemLabel() }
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
    BrowseView --> PhotoEditor
    InventoryView --> PhotoEditor : bag added by hand
    PhotoEditor --> photo
    BrowseView --> CountRun : every bag, or a selection
    CountRun --> marker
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
    InventoryView --> label : a bag's own label, auto print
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

## Status LED wiring

A Raspberry Pi Pico with an RGB LED on GP2 (red), GP3 (green), GP4 (blue), a resistor per color and
the common cathode to GND (common anode: to 3V3, and `ACTIVE_LOW = true` in `firmware/src/main.rs`).
