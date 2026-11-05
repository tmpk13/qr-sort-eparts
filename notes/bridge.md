# Print bridge and status LED

## Printing bridge

- **Printing through tprint, not WebHID**: the printer protocol already lives in `tprint.py` of
  [thermal-printer-py](https://github.com/tmpk13/thermal-printer-py) (USB HID and Bluetooth RFCOMM,
  LZMA blocks). A Python bridge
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

## Label rendering

- **Label text**: drawn with the canvas text API then thresholded to black and white. Thresholding
  keeps letters crisp; letting the printer dither anti-aliased gray gives speckled edges. The QR
  code is drawn module by module at a whole number of dots, with a two module quiet zone, the same
  rule as tprint. "qrsort:bag:7" fits a version 1 symbol. A parts bag's own label caps the code at
  4 dots per module (14.5 mm): uncapped it takes most of a 40x30 label's width, and that label's
  text (part number, quantity, time) needs the room more than a box label's name does.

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
- **LED port access**: the bridge opens the LED's serial port as the user running it, and that user
  needs the `dialout` group.
