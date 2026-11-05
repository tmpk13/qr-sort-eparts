# Scanning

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

- **No automatic turning**: a count written sideways is read after the user turns the photo upright
  in the editor, not by trying the other orientations. Trying both quarter turns always includes an
  upside-down one, and upside down Tesseract reads digits confidently wrong (6 and 9 swap, 18 becomes
  81), which a confidence threshold cannot catch. The editor reads its edited picture without saving
  it, so a photo need not stay turned or cropped just to read the count.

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

## A bag's own label

- **What the code holds**: `qrsort:item:<number>:<when the record was saved, UTC yyyymmddhhmm>`.
  The number is unique in one database only, and the phone app and a desktop browser keep separate
  ones; with the time, a label from another database is refused instead of moving a stranger's
  record. A backup restore keeps numbers and times, so labels stay good; a CSV import numbers anew,
  so they do not. UTC so a time-zone change does not orphan labels (the printed text is local).
  The `qrcode` library splits it into byte and numeric segments, which keeps it a version 2 symbol
  (25 modules) up to five-digit numbers.
- **Read first, its bag's code held**: `pickCode` ranks a bag's own label above every other code, as
  it names the very record. Some frames read only the Data Matrix beside it; captured, that would be
  a new bag wherever the record is not (another box). So once the label is read, the record's raw code
  (and its 1D key) is held with it in `AutoCapture` until the bag leaves the frame.

## Auto capture across restarts

- **Auto capture across restarts**: the "held" code survived stopping the camera, so after
  switching bags the same bag never captured again. Starting the camera and changing the bag or
  batch now reset it.
