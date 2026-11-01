# qr-sort

Sorts parts into bags, bags into boxes, boxes onto shelves, and finds them again. Runs in the
browser: the camera reads the Data Matrix on DigiKey bags (Mouser and LCSC codes, rows of 1D
barcodes, and as a fallback the label's printed text), items are stored in the browser's own
database with an optional photo, and bags and boxes get QR labels from the Supvan thermal printer
through [tprint](../thermal-printer). To retrieve something, the camera reads the box labels on the
shelf and points left or right until the right box is in view; on Android it also comes as an app
that prints from the phone itself.

- `mise run build`: bundle the app into `dist/`
- `mise run dev`: rebuild `dist/` on every source change, with `serve` in another terminal
- `mise run serve`: serve the app and the print bridge on `http://localhost:8790/`, printer over USB
- `mise run serve-bt`: the same with the printer over Bluetooth
- `mise run serve-tls`: HTTPS on the LAN so a phone's camera works (once before: `mise run cert`)
- `mise run apk-install`: build the Android app and install it on the phone over adb
- `mise run test`: the TypeScript and Python tests

`mise tasks` lists the rest. User guide: [docs/USAGE.md](docs/USAGE.md). Design notes:
[NOTES.md](NOTES.md). Components: [ARCHITECTURE.md](ARCHITECTURE.md).
