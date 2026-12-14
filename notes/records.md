# Records

## Shelf order

- **Shelf order**: boxes carry a position, 1 at the left. Moving a box renumbers both shelves
  1..n in one transaction so there are never gaps or duplicates; the guidance is just the
  difference of two positions.

## Records

- **One record per bag**: an earlier version kept one record per part number per box and summed
  the quantities of later bags into it. That hid how many bags there were and what each held, so
  every bag is now a record of its own. What stays is the rescan check: a new record whose label
  (its raw code, or a code an earlier version summed in, kept in `merged`) is already recorded in
  the same place (the box, else the bag, else the batch, else "loose") is not saved again ("already
  counted"); autofocus hunting and a bag shown twice would otherwise double it. Moving items never
  combines them. Records summed by the earlier version keep their totals; their labels' own
  quantities are still in `raw` and `merged` if they ever need splitting.
- **Items straight in a box**: an item carries `boxId` only while it is in no bag; the store clears
  it whenever a bag is given, so a bagged item's box is always its bag's. A loose item in a box has
  the box as its rescan scope, the same as the box's bags, so one label counts once anywhere in the
  box. On import an empty cell in a Bag column means "no bag" (qr-sort's own CSV writes one for these
  items), while a table without a Bag column says nothing about bags: its rows keep going into the
  table's bag, so Drive sheets with only a Box or Bin column import as before. The setting for what
  is being filled is `currentPlaceId` (a bag or a box); `migrate()` carries the old `currentBagId`.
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
- **Backups and photos**: a version 3 backup carries every photo as a data URL keyed by item id
  (`photos`), so one JSON file holds everything; base64 makes it about a third larger than the
  images. A zip would be smaller but needs a zip library. Photos are decoded before the old records
  are cleared, so a damaged one fails the restore and changes nothing. Version 1 and 2 backups have
  no photos and restore with every `hasPhoto` cleared; a bag added with only a photo then comes back
  with nothing to identify it by.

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

## Flags and projects

- **Flags are single words**: lower case, split on spaces, commas and semicolons (`parseFlags`), since
  the CSV joins them with spaces and the import splits them back. "unidentified" is never a button:
  the store sets and clears it. A flag armed for the next bag only is spent when a record is saved,
  not on a rescan ("already counted") and not on a draft that is discarded. The armed flags and the
  project for new bags live in settings, so they survive a reload like batch mode does.

## Change log

- **The stored log wins**: `put()` builds a record's `changes` from the stored record plus the
  difference to the new version, and ignores the log on the copy being saved. A form held open while
  a count was read or the record moved would otherwise wipe those entries when saved. Logged: count,
  bag quantity, place (bag or box), flags other than unidentified, project; identity fields (part
  numbers, name) are corrections and are not. New records and rescans log nothing. Backups keep the
  log; a CSV import ignores the changes column, as the text form does not parse back reliably.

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
