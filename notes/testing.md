# Testing

## Tests

- **Store tests**: run on `fake-indexeddb` under bun, which is enough to cover the transactions.
- **Headless checks**: Firefox's `--screenshot` captures on the load event, before the app's
  asynchronous database open resolves, so it only shows the page background. Playwright's
  Chromium is used instead, with a Y4M clip as a fake camera (`--use-file-for-fake-video-capture`),
  which exercises the real camera, worker and capture path. Playwright's own downloader fails
  under bun with `ERR_TLS_CERT_ALTNAME_INVALID`; the zips from its `--dry-run` URLs unpacked into
  Playwright's browser cache (`ms-playwright/<name>/` in the user's cache directory) with an
  `INSTALLATION_COMPLETE` marker work.

- **Labels with known codes**: a bag's own label holds the time its record was saved, unknown until
  the record exists, while the fake camera's clip is fixed at launch. The label test restores a backup
  of records with known times first, so the clip can show their label.
- **Order of equal hits**: items are stored under random UUID keys and read back in key order, so
  search hits of equal score (and any list kept in storage order) come in a random order; tests compare
  such lists sorted.

## Android device checks

- **Checked on an emulator** (Android 13, WebView 109, older than any updated phone): requests from
  dedicated workers (the decoder's module worker and its wasm, tesseract's worker, engine and
  language data) and bodiless fetch POSTs all reach `shouldInterceptRequest`; the camera opens
  both pre-granted and asked on demand (startup dialog denied, then the page's request raised it
  again). `mise run apk-check` repeats this on whatever adb sees (`ANDROID_SERIAL` picks one).
- **Device check over raw CDP**: Playwright 1.64's `connectOverCDP` hung on WebView 109, so the
  check sends `Runtime.evaluate` over the page's DevTools socket itself (debug builds turn WebView
  debugging on). It writes no records and prints only with `PRINT=1` and a printer that answers.
