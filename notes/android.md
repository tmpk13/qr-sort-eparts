# Android app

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
  as a WebView cannot download a blob URL. The file crosses the JavaScript bridge as one base64
  string, so a backup with many photos makes a string of tens of MB.
