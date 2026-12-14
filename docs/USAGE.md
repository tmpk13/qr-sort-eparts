# User guide

## Use

- **Inventory**: pick or make the bag being filled (or pick a box to put bags straight into it, outside
  any bag), start the camera, hold each bag in view. With
  auto scan on, a bag is captured once it has settled in the frame and the next one only after it
  has been taken away. Auto save stores it at once; otherwise the parsed fields appear for checking.
  A big sign over the picture says what happened: green saved, orange "already counted", magenta
  saved unidentified with a code, violet saved unidentified with no code. Scanning a bag label
  switches to that bag, scanning a box label puts the bag being filled in that box, or, with no bag
  being filled, fills that box itself. "Retake last" takes
  the photo of the bag saved last again. "Add by hand" is for a bag with no code that reads: take
  its photo there and fill in what is known. "Scan a photo" reads a picture instead of the camera
  (opening "Add by hand" with it when nothing in it reads); the slider zooms.
- **A bag's own label**: any record can get a label of its own (Label in its form or in Recent, Print
  labels for an edit-mode selection, or every bag as it is saved with "Print label" on): its number,
  what it is, the bag quantity and when it was saved, with a QR code of the number and that time. It is
  read before any other code in view, and the bag's distributor code is then ignored while the bag stays
  in view. In Inventory it moves the record into the bag or box being filled (or the batch), with the
  flags armed; with nothing being filled it says where the bag belongs. In Find it says what the bag is
  and where it goes, and "This is it" for the part looked for. A label from another database (the same
  number saved at another time) is refused.
- **Flags and projects**: every record has flags (buttons for uncounted, unopened and low by default;
  the list is in Settings) and a project, what the parts are for. Under the bag being filled, a flag
  clicked once goes on the next bag saved, twice on every bag, a third time on none; the project field
  there goes on every bag saved. A record's own form and an edit-mode selection set them too. Both are
  searchable and in the CSV.
- **History**: a record logs changes to its count (`Q+1`, `Q-2`), bag quantity, place, flags and
  project, with the time; its form lists them under History and the CSV has them in a changes column.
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
  the writing; with "Read marker count" on, each saved bag's count is read from its photo. A count
  written sideways reads once its photo is turned upright: "Edit photo" (in a record, or on a bag being
  added by hand) turns a photo a quarter at a time and crops it by dragging, and "Read count" there reads
  the edited picture without keeping it. "Read counts" (in Browse, or for an edit-mode selection) reads
  every bag's photo in turn and lists what it found; counts that differ and read confidently start
  ticked, and "Save" keeps the ticked ones.
- **Read text**: with no code in view for a while, the label's printed text is read; reads below the
  confidence set in Settings are not used.
- **Find**: search by part number, name, type, bag or box. Pick a result (the page scrolls down to it
  and the camera), point the camera at the shelf: an arrow says how many boxes left or right, a check mark means this box (or this bag).
  Without a target, pointing at a label lists what is in it.
- **Browse**: shelves, boxes (numbered left to right) and bags as a tree; edit names and places,
  print labels, open items. A box lists its bags, then the items in it outside any bag. Items sort as
  scanned or by type then value, in each bag and in a box's "All parts" list. "Not placed" collects
  anything without a home. Edit mode selects with click and shift-click (shelves too) and moves items
  to a bag or straight into a box, bags to a box, boxes to a shelf; one thing selected can be renamed,
  and anything selected deleted. Export CSV: everything, one shelf, box or bag (its CSV button), or
  what is selected in edit mode; export and backup file names carry the date and time.
- **Import**: in Settings, every CSV file and Google Sheet in a Drive folder (through the Drive
  script and Worker below), or one CSV file. Columns are matched by heading: qr-sort's own CSV and distributor
  order exports; other columns go in the notes. Rows go in the bag, box and shelf they name
  ("Bag 3", "Bag 3: Resistors" or a name), made when missing, else in a bag named after their file. A
  row naming a box with its Bag cell empty goes straight into the box; without a Bag column, it goes in
  the file's bag in that box. Importing again adds only new rows.
- **Settings**: the toggles, text confidence, the flag buttons, the marker color, the status LED, the
  bridge URL and label size, the camera, imports, backups (every record and photo in one JSON file),
  CSV.

## Phone app (Android)

Allow "Nearby devices" and the camera on first start. The printer is found by its name (`T0...`,
paired or not) and remembered. Android 8 or newer.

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
