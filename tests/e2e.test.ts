// The built app in a real browser whose camera is a clip of a bag code. Runs with E2E=1 only.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { chromium, type Browser, type Page } from "playwright";
import { prepareZXingModule, readBarcodes, writeBarcode } from "zxing-wasm/full";
import worker, { type Env } from "../worker/src/index.ts";
import { tuneFor } from "../src/marker.ts";
import { labelStamp } from "../src/model.ts";
import { DK_NEW, DK_OLD } from "./fixtures.ts";
import { makeY4m } from "./y4m.ts";

const enabled = process.env.E2E === "1";
const dist = new URL("../dist/", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "qr-sort-e2e-"));
const shots = new URL("../.screenshots/", import.meta.url).pathname;
const shot = (page: Page, name: string) => page.screenshot({ path: join(shots, `${name}.png`) });

prepareZXingModule({
    overrides: { wasmBinary: await Bun.file("node_modules/zxing-wasm/dist/full/zxing_full.wasm").arrayBuffer() },
});

async function clip(text: string, format: "DataMatrix" | "QRCode" | "Code128", scale = 6): Promise<string> {
    const written = await writeBarcode(text, { format, scale });
    const png = PNG.sync.read(Buffer.from(await written.image!.arrayBuffer()));
    const path = join(work, `${format}-${Math.random().toString(36).slice(2)}.y4m`);
    await Bun.write(path, makeY4m(png.width, png.height, png.data, 640, 480, 10));
    return path;
}

function serveDist() {
    const server = Bun.serve({
        port: 0,
        async fetch(req) {
            const p = new URL(req.url).pathname;
            if (p === "/api/printer") {
                return Response.json({ ok: false, error: "no printer in the test" }, { status: 503 });
            }
            if (p === "/api/led") {
                return Response.json({ ok: true, attached: false, port: null });
            }
            const f = Bun.file(join(dist, p === "/" ? "index.html" : p.slice(1)));
            return (await f.exists()) ? new Response(f) : new Response("not found", { status: 404 });
        },
    });
    return { url: `http://localhost:${server.port}`, stop: () => server.stop(true) };
}

async function launch(video: string, errors: string[]): Promise<{ browser: Browser; page: Page }> {
    const browser = await chromium.launch({
        args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
            `--use-file-for-fake-video-capture=${video}`],
    });
    const context = await browser.newContext({ permissions: ["camera"], viewport: { width: 900, height: 1200 } });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    const expected = (text: string) => text.includes("/api/printer") || text.includes("status of 503");
    page.on("console", (m) => m.type() === "error" && !expected(m.text()) && errors.push(m.text()));
    page.on("response", (r) => r.status() >= 400 && !expected(r.url()) && errors.push(`${r.status()} ${r.url()}`));
    page.on("dialog", (d) => void d.accept());
    return { browser, page };
}

async function loadSample(page: Page, url: string): Promise<void> {
    await page.goto(`${url}/#settings`);
    await page.getByRole("button", { name: "Load sample data" }).click();
    await page.getByText("Sample data loaded").waitFor();
}

describe.skipIf(!enabled)("app in a browser", () => {
    let site: ReturnType<typeof serveDist>;
    beforeAll(() => {
        site = serveDist();
    });
    afterAll(() => site.stop());

    test("browse tree, a scannable label, and auto capture of a DigiKey bag", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip(DK_OLD, "DataMatrix"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Browse" }).click();
            const tree = page.locator(".tree");
            await tree.getByText("Shelf 1: Left wall").waitFor();
            expect(await tree.textContent()).toContain("Box 1: Passives");
            expect(await tree.textContent()).toContain("Box 3: Connectors");
            await tree.getByText("Box 1: Passives").click();
            await tree.locator("summary").filter({ hasText: "Bag 1: 0805 resistors" }).waitFor();
            await shot(page, "browse");
            await tree.getByRole("button", { name: "Label" }).first().click();
            const canvas = page.locator("canvas.label-preview");
            await canvas.waitFor();
            expect(await canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual([320, 240]);
            const dataUrl = await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL("image/png"));
            const png = Buffer.from(dataUrl.split(",")[1], "base64");
            const read = await readBarcodes(new Uint8Array(png), { formats: ["QRCode"] });
            expect(read.map((r) => r.text)).toEqual(["qrsort:box:1"]);
            expect(await page.locator(".modal").textContent()).toContain("from settings");
            expect(await page.locator(".modal").textContent()).toContain("Printer: no printer in the test");
            await shot(page, "label");
            await page.getByRole("button", { name: "Close" }).click();

            await page.getByRole("button", { name: "Inventory" }).click();
            expect(await page.locator("select").first().inputValue()).toBe("bag-1");
            await page.getByRole("button", { name: "Start camera" }).first().click();
            // The big sign over the picture, then the item in the recent list.
            const sign = page.locator(".camera .flash.ok");
            await sign.waitFor({ timeout: 20000 });
            expect(await sign.textContent()).toBe("Saved I-4 SN74LVC1G08DBVR x10");
            await shot(page, "inventory-saved");
            const recent = page.locator(".list").last();
            await recent.getByText("I-4 SN74LVC1G08DBVR").waitFor();
            await page.waitForTimeout(3000);
            expect(await recent.getByText("I-4 SN74LVC1G08DBVR").count()).toBe(1);
            const row = recent.locator("li").filter({ hasText: "I-4" });
            expect(await row.textContent()).toContain("Bag 1: 0805 resistors");
            expect(await row.textContent()).toContain("x10");
            expect(await recent.locator("img.thumb").count()).toBe(1);
            await shot(page, "inventory");

            // Digital zoom: the fake camera has no zoom of its own, so the picture is scaled.
            const zoom = page.locator(".camera .zoom input");
            await zoom.fill("2");
            expect(await page.locator(".camera video").getAttribute("style")).toContain("scale(2)");
            await zoom.fill("1");

            // The same label again while filling another bag of the same box: counted once, and the sign says where.
            await page.getByRole("button", { name: "Stop camera" }).click();
            await page.getByLabel("Bag or box being filled").selectOption("bag-2");
            await page.getByRole("button", { name: "Start camera" }).first().click();
            const moved = page.locator(".camera .flash.elsewhere");
            await moved.waitFor({ timeout: 20000 });
            // It is the very same label, so it is not counted twice either.
            expect(await moved.textContent()).toBe("Already counted: I-4 SN74LVC1G08DBVR in Bag 1: 0805 resistors");
            await shot(page, "inventory-elsewhere");
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("finding a part: directions from a box label, box contents, bag placement by label", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Find" }).click();
            await page.getByPlaceholder(/Part number/).fill("sn74");
            await page.locator(".list li.clickable").first().click();
            expect(await page.locator(".target").textContent()).toContain("I-3 Single AND gate");
            expect(await page.locator(".target").textContent()).toContain("Bag 3: Logic in Box 2: Semiconductors");
            await page.getByRole("button", { name: "Start camera" }).first().click();
            await page.locator(".guide").waitFor({ timeout: 20000 });
            expect(await page.locator(".guide").textContent()).toBe("1 to the right");
            await shot(page, "find");

            await page.getByRole("button", { name: "Clear" }).click();
            const here = page.locator(".panel").last();
            await here.getByText("Box 1: Passives").waitFor();
            expect(await here.textContent()).toContain("Bag 1: 0805 resistors");
            expect(await here.textContent()).toContain("2 items");

            await page.getByRole("button", { name: "Inventory" }).click();
            await page.locator("select").first().selectOption("bag-3");
            await page.getByRole("button", { name: "Start camera" }).first().click();
            await page.getByText("Bag 3: Logic is now in Box 1: Passives").waitFor({ timeout: 20000 });
            // With no bag being filled, a box label starts filling that box itself.
            await page.getByLabel("Bag or box being filled").selectOption("");
            await page.getByText("Now filling Box 1: Passives directly, outside any bag").waitFor({ timeout: 20000 });
            expect(await page.getByLabel("Bag or box being filled").inputValue()).toBe("box-1");
            await page.getByRole("button", { name: "Browse" }).click();
            await page.locator(".tree").getByText("Box 1: Passives").click();
            await page.locator(".tree").getByText("Bag 3: Logic").waitFor();

            // From a search result straight to the item in Browse.
            await page.getByRole("button", { name: "Find" }).click();
            await page.getByPlaceholder(/Part number/).fill("i-3");
            await page.locator(".list li.clickable").first().getByRole("button", { name: "Open" }).click();
            await page.locator(".modal").getByText("I-3 Single AND gate").waitFor();
            expect(await page.locator(".tree li.focused").first().textContent()).toContain("I-3");
            await shot(page, "browse-from-find");
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("a box filled directly: the scan sits in it outside any bag, in Browse and in Find", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip(DK_OLD, "DataMatrix"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByLabel("Bag or box being filled").selectOption("box-2");
            await page.getByText("Straight into Box 2: Semiconductors in Shelf 1: Left wall #2, outside any bag.").waitFor();
            await page.getByRole("button", { name: "Start camera" }).first().click();
            const sign = page.locator(".camera .flash.ok");
            await sign.waitFor({ timeout: 20000 });
            expect(await sign.textContent()).toBe("Saved I-4 SN74LVC1G08DBVR x10");
            await page.getByRole("button", { name: "Stop camera" }).click();
            expect(await page.locator(".list").last().locator("li").filter({ hasText: "I-4" }).textContent())
                .toContain("Box 2: Semiconductors");

            await page.getByRole("button", { name: "Browse" }).click();
            const tree = page.locator(".tree");
            const box = tree.locator("xpath=.//details[summary[contains(., 'Box 2: Semiconductors')]]");
            await box.locator("xpath=./summary").click();
            expect(await box.locator("xpath=./summary").textContent()).toContain("1 bags, 2 parts, 20 pieces");
            const direct = box.locator("details.box-direct");
            expect(await direct.locator("summary").textContent()).toContain("Outside any bag 1 items");
            await direct.getByText("I-4 SN74LVC1G08DBVR").waitFor();
            await shot(page, "box-direct");

            await page.getByRole("button", { name: "Find" }).click();
            await page.getByPlaceholder(/Part number/).fill("i-4");
            await page.locator(".list li.clickable").first().click();
            expect(await page.locator(".target").textContent())
                .toContain("I-4 SN74LVC1G08DBVR: Box 2: Semiconductors in Shelf 1: Left wall #2");
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("edit mode renames and deletes; first selections scroll clear of the bar, and to the target in Find", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            await page.setViewportSize({ width: 420, height: 640 });

            // Find on a phone: the target and the camera sit below the results, so the first pick scrolls to them.
            await page.getByRole("button", { name: "Find" }).click();
            await page.getByPlaceholder(/Part number/).fill("r");
            await page.locator(".list li.clickable").first().click();
            await page.locator(".panel.target").waitFor();
            await page.waitForFunction(() => window.scrollY > 0);
            const target = (await page.locator(".panel.target").boundingBox())!;
            expect(target.y).toBeGreaterThanOrEqual(0);
            expect(target.y + target.height).toBeLessThanOrEqual(640);

            await page.getByRole("button", { name: "Browse", exact: true }).click();
            await page.getByRole("button", { name: "Edit mode" }).click();
            const list = page.locator(".edit-list");
            await list.locator("li").first().waitFor();
            await page.evaluate(() => window.scrollTo(0, 0));
            // The lowest row fully in view: once selected, it and the rows below it clear the bar.
            const low = await list.locator("li[data-row]").evaluateAll((rows) => {
                const fits = rows.filter((r) => r.getBoundingClientRect().bottom < window.innerHeight);
                return (fits.at(-1) as HTMLElement).dataset.row!;
            });
            const lowRow = list.locator(`li[data-row="${low}"]`);
            await lowRow.click();
            const bar = page.locator(".selection-bar");
            await bar.waitFor();
            const clear = await lowRow.evaluate((row) => row.getBoundingClientRect().bottom
                <= document.querySelector(".selection-bar")!.getBoundingClientRect().top);
            expect(clear).toBe(true);
            await shot(page, "edit-first-selection");
            await bar.getByRole("button", { name: "Select none" }).click();

            // A shelf is a row of its own: renamed here. So is an item.
            await list.locator("li.shelf").first().click();
            await bar.getByLabel("New name").fill("Main wall");
            await bar.getByRole("button", { name: "Rename" }).click();
            await list.locator("li.shelf").filter({ hasText: "Shelf 1: Main wall" }).waitFor();
            await list.locator("li.shelf").first().click();
            await list.locator("li.item").filter({ hasText: "I-2 " }).click();
            expect(await bar.getByLabel("New name").inputValue()).toBe("");
            await bar.getByLabel("New name").fill("Spare 1k");
            await bar.getByLabel("New name").press("Enter");
            await list.locator("li.item").filter({ hasText: "I-2 1k Spare 1k" }).waitFor();
            await bar.getByRole("button", { name: "Select none" }).click();

            // The selection exported on its own: one bag names the file.
            await list.locator("li.bag").filter({ hasText: "Bag 1: 0805 resistors" }).click();
            const download = page.waitForEvent("download");
            await bar.getByRole("button", { name: "Export selected" }).click();
            const file = await download;
            expect(file.suggestedFilename()).toMatch(/^qr-sort-bag-1-\d{4}-\d\d-\d\d-\d{4}\.csv$/);
            const rows = (await Bun.file((await file.path())!).text()).trim().split("\r\n");
            expect(rows.slice(1).map((r) => r.split(",")[0])).toEqual(["I-1", "I-2"]);
            await bar.getByRole("button", { name: "Select none" }).click();

            // An empty bag and an empty box, deleted together.
            await list.locator("li.bag").filter({ hasText: "Bag 2: Ceramic caps" }).click();
            await list.locator("li.box").filter({ hasText: "Box 3: Connectors" }).click();
            await bar.getByRole("button", { name: "Delete selected" }).click();
            await page.getByText("Deleted 1 bags, 1 boxes").waitFor();
            expect(await list.textContent()).not.toContain("Ceramic caps");
            expect(await list.textContent()).not.toContain("Connectors");
            expect(await list.locator("li.item").count()).toBe(3);
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("flag buttons and a project go on the next scans; records and selections take flags and projects", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip(DK_OLD, "DataMatrix"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByRole("button", { name: "unopened" }).click();
            await page.getByRole("button", { name: "uncounted" }).click();
            await page.getByRole("button", { name: "uncounted next" }).click();
            await page.getByRole("button", { name: "uncounted every" }).waitFor();
            await page.getByLabel("Project for the next bags").fill("Synth");
            await page.getByRole("button", { name: "Start camera" }).first().click();
            await page.locator(".camera .flash.ok").waitFor({ timeout: 20000 });
            await page.getByRole("button", { name: "Stop camera" }).click();
            const row = page.locator(".list").last().locator("li").filter({ hasText: "I-4" });
            expect(await row.locator(".flag").allTextContents()).toEqual(["unopened", "uncounted"]);
            expect(await row.textContent()).toContain("for Synth");
            // The next-bag flag is spent; the every-bag one stays armed.
            await page.getByRole("button", { name: "unopened", exact: true }).waitFor();
            await page.getByRole("button", { name: "uncounted every" }).waitFor();
            await shot(page, "flags");

            await page.getByRole("button", { name: "Browse", exact: true }).click();
            await page.getByRole("button", { name: "Edit mode" }).click();
            const list = page.locator(".edit-list");
            await list.locator("li.item").filter({ hasText: "I-1 " }).click();
            await list.locator("li.item").filter({ hasText: "I-2 " }).click();
            const bar = page.locator(".selection-bar");
            await bar.getByRole("button", { name: "low" }).click();
            await page.getByText("Flagged 2 items: low").waitFor();
            await bar.getByLabel("Project for the selected items").fill("Lab");
            await bar.getByRole("button", { name: "Set project" }).click();
            await page.getByText("2 items are for Lab").waitFor();
            expect(await bar.getByRole("button", { name: "low" }).getAttribute("aria-pressed")).toBe("true");
            await list.locator("li.item").filter({ hasText: "I-1 " }).getByRole("button", { name: "Open" }).click();
            const modal = page.locator(".modal");
            expect(await modal.getByLabel("Project").inputValue()).toBe("Lab");
            expect(await modal.getByRole("button", { name: "low" }).getAttribute("aria-pressed")).toBe("true");
            // A flag taken off in the record itself, and two parts used: the history has it all.
            await modal.getByRole("button", { name: "low" }).click();
            await modal.getByLabel("Current count").fill("98");
            await modal.getByRole("button", { name: "Save" }).click();
            await list.locator("li.item").filter({ hasText: "I-1 " }).getByRole("button", { name: "Open" }).click();
            await modal.locator("details.history summary").click();
            expect(await modal.locator("details.history li span:last-child").allTextContents())
                .toEqual(["-low", "Q-2", "project Lab", "+low", "added, bag of 100"]);
            await shot(page, "history");
            await modal.getByRole("button", { name: "Close" }).click();
            await page.getByRole("button", { name: "Find" }).click();
            await page.getByPlaceholder(/Part number/).fill("lab");
            // Equal scores come in storage order, so compared sorted.
            expect((await page.locator(".list li.clickable .title").allTextContents()).sort())
                .toEqual(["I-1 10k RC0805FR-0710KL", "I-2 1k RC0805FR-071KL"]);
            await page.getByPlaceholder(/Part number/).fill("low");
            expect(await page.locator(".list li.clickable .title").allTextContents()).toEqual(["I-2 1k RC0805FR-071KL"]);
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("a bag's own label: Find knows the part, Inventory moves it, read before its distributor code", async () => {
        const created = Date.UTC(2023, 10, 14, 22, 13, 20);
        const own = `qrsort:item:1:${labelStamp(created)}`;
        const errors: string[] = [];
        const { browser, page } = await launch(await clip(own, "QRCode"), errors);
        try {
            // Records with known times, so the label's text is known before the camera starts.
            const backup = { app: "qr-sort", version: 2, exported: 0, shelves: [{ id: "shelf-1", name: "Wall", created: 0 }],
                boxes: [{ id: "box-1", name: "Passives", shelfId: "shelf-1", position: 1, created: 0 },
                    { id: "box-2", name: "Semis", shelfId: "shelf-1", position: 2, created: 0 }],
                bags: [{ id: "bag-1", name: "Resistors", boxId: "box-1", created: 0 }],
                items: [{ id: crypto.randomUUID(), seq: 1, bagId: "bag-1", mpn: "RC0805FR-0710KL", qty: 100,
                    source: "digikey", raw: DK_NEW, created, updated: created },
                { id: crypto.randomUUID(), seq: 2, boxId: "box-2", mpn: "LM358", qty: 10, source: "manual",
                    created: created + 1000, updated: created + 1000 }],
                batches: [], counters: { shelf: 1, box: 2, bag: 1, item: 2 } };
            const backupFile = join(work, "own-label-backup.json");
            await Bun.write(backupFile, JSON.stringify(backup));
            await page.goto(`${site.url}/#settings`);
            await page.getByLabel("Restore backup").setInputFiles(backupFile);
            await page.getByText("Backup restored").waitFor();

            // Find without a target: the label says what the bag is and where it belongs.
            await page.getByRole("button", { name: "Find" }).click();
            await page.getByRole("button", { name: "Start camera" }).first().click();
            const seen = page.locator(".panel").last();
            await seen.getByText("I-1 10k RC0805FR-0710KL").waitFor({ timeout: 20000 });
            expect(await seen.textContent()).toContain("Bag 1: Resistors in Box 1: Passives in Shelf 1: Wall #1");
            // Looking for another part, the bag in view says where the camera is.
            await page.getByPlaceholder(/Part number/).fill("lm358");
            await page.locator(".list li.clickable").first().click();
            await page.locator(".guide").filter({ hasText: "1 to the right" }).waitFor({ timeout: 20000 });
            await page.getByRole("button", { name: "Clear" }).click();
            await page.getByPlaceholder(/Part number/).fill("rc0805");
            await page.locator(".list li.clickable").first().click();
            await page.locator(".guide").filter({ hasText: "This is it: I-1 RC0805FR-0710KL" }).waitFor({ timeout: 20000 });
            await shot(page, "find-own-label");
            await page.getByRole("button", { name: "Stop camera" }).click();

            // Inventory: the label moves its record into the box being filled.
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByLabel("Bag or box being filled").selectOption("box-2");
            await page.getByRole("button", { name: "Start camera" }).first().click();
            const sign = page.locator(".camera .flash.ok");
            await sign.waitFor({ timeout: 20000 });
            expect(await sign.textContent()).toBe("Moved I-1 10k RC0805FR-0710KL to Box 2: Semis");
            await page.getByRole("button", { name: "Stop camera" }).click();

            // The label beside the bag's DigiKey code: the label wins, so no new record from the code.
            const b64 = async (text: string, format: "QRCode" | "DataMatrix") =>
                Buffer.from(await (await writeBarcode(text, { format, scale: 6 })).image!.arrayBuffer()).toString("base64");
            const compose = (codes: string[]) => page.evaluate(async (images: string[]) => {
                const loaded = await Promise.all(images.map(async (src) => {
                    const img = new Image();
                    img.src = `data:image/png;base64,${src}`;
                    await img.decode();
                    return img;
                }));
                const c = document.createElement("canvas");
                c.width = loaded.reduce((w, i) => w + i.width + 60, 60);
                c.height = Math.max(...loaded.map((i) => i.height)) + 120;
                const ctx = c.getContext("2d")!;
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, c.width, c.height);
                loaded.reduce((x, i) => (ctx.drawImage(i, x, 60), x + i.width + 60), 60);
                return c.toDataURL("image/png").split(",")[1];
            }, codes);
            const photo = async (name: string, codes: string[]) => {
                const file = join(work, name);
                await Bun.write(file, Buffer.from(await compose(codes), "base64"));
                return file;
            };
            const both = await photo("own-and-dm.png", [await b64(DK_NEW, "DataMatrix"), await b64(own, "QRCode")]);
            await page.getByLabel("Bag or box being filled").selectOption("bag-1");
            await page.getByLabel("Scan a photo").setInputFiles(both);
            await page.getByText("Moved I-1 10k RC0805FR-0710KL to Bag 1: Resistors").first().waitFor();
            await page.getByLabel("Scan a photo").setInputFiles(both);
            await page.getByText("Already in Bag 1: Resistors: I-1 10k RC0805FR-0710KL").first().waitFor();
            const recent = page.locator(".list").last();
            expect(await recent.locator("li").count()).toBe(2);
            await page.getByLabel("Scan a photo").setInputFiles(await photo("alien.png",
                [await b64("qrsort:item:1:199901010000", "QRCode")]));
            await page.getByText("This I-1 label is from another database").first().waitFor();

            // Printing a label for each bag saved: tried, and the missing printer is told.
            await page.getByLabel("Print label").check();
            await page.getByLabel("Scan a photo").setInputFiles(await photo("dk-old.png", [await b64(DK_OLD, "DataMatrix")]));
            await page.getByText("Label for I-3: Printer: no printer in the test").waitFor({ timeout: 20000 });
            // The label itself: I-3 with its number and the time it was saved, in a version 2 code.
            await recent.locator("li").filter({ hasText: "I-3" }).getByRole("button", { name: "Label" }).click();
            const canvas = page.locator("canvas.label-preview");
            await canvas.waitFor();
            const png = Buffer.from((await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL("image/png"))).split(",")[1],
                "base64");
            const read = await readBarcodes(new Uint8Array(png), { formats: ["QRCode"] });
            expect(read.map((r) => r.text)).toHaveLength(1);
            expect(read[0].text).toMatch(/^qrsort:item:3:\d{12}$/);
            expect(await page.locator(".modal h2").textContent()).toBe("Label for I-3");
            await shot(page, "item-label");
            await page.getByRole("button", { name: "Close" }).click();

            // Edit mode prints the labels of what is selected, and says why it could not.
            await page.getByRole("button", { name: "Browse", exact: true }).click();
            await page.getByRole("button", { name: "Edit mode" }).click();
            await page.locator(".edit-list li.item").filter({ hasText: "I-1 " }).click();
            await page.locator(".edit-list li.bag").first().click();
            await page.locator(".selection-bar").getByRole("button", { name: "Print labels" }).click();
            await page.getByText("Printed 0 of 2 labels. Printer: no printer in the test").waitFor({ timeout: 20000 });
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 90000);

    test("1D barcodes into a batch, the batch into a bag, then cleared", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("1PGRM188R71H104KA93D", "Code128", 2), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByLabel("Batch mode").check();
            await page.getByRole("button", { name: "Start camera" }).first().click();
            const sign = page.locator(".camera .flash.ok");
            await sign.waitFor({ timeout: 20000 });
            expect(await sign.textContent()).toBe("Saved I-4 100nF GRM188R71H104KA93D");
            const batch = page.locator(".batch-box");
            await batch.getByText("1 items, 1 not in a bag").waitFor();
            expect(await batch.textContent()).toMatch(/Batch 1 [A-Z2-9]{4}/);
            await shot(page, "batch");
            await page.getByRole("button", { name: "Stop camera" }).click();
            await batch.locator("select").selectOption("bag-2");
            await batch.getByRole("button", { name: "Put batch in bag" }).click();
            await page.getByText("Put 1 items into Bag 2: Ceramic caps").waitFor();
            await batch.getByRole("button", { name: "Clear batch" }).click();
            await page.getByRole("button", { name: "Start batch" }).waitFor();

            await page.getByRole("button", { name: "Browse" }).click();
            await page.locator(".tree").getByText("Box 1: Passives").click();
            await page.locator(".tree summary").filter({ hasText: "Bag 2: Ceramic caps" }).click();
            await page.locator(".tree").getByText("I-4 100nF GRM188R71H104KA93D").waitFor();
            expect(await page.locator(".tree").textContent()).not.toContain("Batches");
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("unidentified codes and photos are filed where scanned, flagged; retake; edit mode; CSV export", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("hello world", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByRole("button", { name: "Start camera" }).first().click();
            const unknownSign = page.locator(".camera .flash.unknown");
            await unknownSign.waitFor({ timeout: 20000 });
            expect(await unknownSign.textContent()).toBe("Unidentified: I-4 in Bag 1: 0805 resistors");
            await page.getByText("1 unidentified code waits to be identified.").waitFor();
            await shot(page, "unidentified");
            // Keep the code in view from being taken again while the rest is done by hand.
            await page.getByLabel("Auto scan").uncheck();

            await page.getByRole("button", { name: "Retake last (I-4)" }).click();
            await page.getByText("New photo for I-4 hello world").waitFor();

            // Added by hand with a photo and nothing else: an unidentified photo in the bag being filled.
            await page.getByRole("button", { name: "Add by hand" }).click();
            const draft = page.locator(".panel.draft");
            await draft.getByRole("button", { name: "Take photo" }).click();
            await draft.locator("img.photo").waitFor();
            expect(await draft.textContent()).toContain("goes into Bag 1: 0805 resistors flagged unidentified");
            await draft.getByRole("button", { name: "Save" }).click();
            const photoSign = page.locator(".camera .flash.nocode");
            await photoSign.waitFor();
            expect(await photoSign.textContent()).toBe("No code: I-5 in Bag 1: 0805 resistors, unidentified");
            await page.getByText("1 unidentified code and 1 photo with no code wait to be identified.").waitFor();
            await shot(page, "photo-no-code");
            await page.getByRole("button", { name: "Stop camera" }).click();

            await page.getByRole("button", { name: "Browse" }).click();
            const tree = page.locator(".tree");
            const unknown = tree.locator("details.unknown");
            const photos = tree.locator("details.nocode");
            expect(await unknown.textContent()).toContain("I-4 hello world unidentifiedBag 1: 0805 resistors");
            expect(await photos.textContent()).toContain("I-5 (photo, no code) unidentifiedBag 1: 0805 resistors");
            await photos.locator("img.thumb").waitFor();
            // They are in the bag they were scanned into, marked.
            await tree.locator("summary").filter({ hasText: "Box 1: Passives" }).click();
            const bag = (name: string) => tree.locator(`xpath=.//details[summary[contains(., '${name}')]]`);
            await bag("Bag 1: 0805 resistors").locator("summary").first().click();
            expect(await bag("Bag 1: 0805 resistors").locator("xpath=./summary").textContent())
                .toContain("4 items, 2 unidentified");
            await bag("Bag 1: 0805 resistors").locator("li.unknown").filter({ hasText: "I-4 hello world" }).waitFor();
            await bag("Bag 1: 0805 resistors").locator("li.nocode").filter({ hasText: "I-5 (photo, no code)" }).waitFor();
            await shot(page, "browse-unidentified");

            // Edit mode moves them with the rest; the flag stays.
            await page.getByRole("button", { name: "Edit mode" }).click();
            const list = page.locator(".edit-list");
            await list.locator("li.item").filter({ hasText: "I-1 " }).click();
            await list.locator("li.item").filter({ hasText: "I-3 " }).click({ modifiers: ["Shift"] });
            expect(await list.locator("li.selected").count()).toBe(5);
            await shot(page, "edit-mode");
            await page.getByLabel("Move items to").selectOption("bag-2");
            await page.getByRole("button", { name: "Move items" }).click();
            await page.getByText("Moved 5 items to Bag 2: Ceramic caps").waitFor();
            await list.locator("li.item.unknown").filter({ hasText: "I-4 hello world (unidentified)" }).waitFor();
            await list.locator("li.item.nocode").filter({ hasText: "I-5 (photo, no code) (unidentified)" }).waitFor();
            await page.getByRole("button", { name: "Done editing" }).click();
            expect(await unknown.textContent()).toContain("I-4 hello world unidentifiedBag 2: Ceramic caps");
            await tree.locator("summary").filter({ hasText: "Box 1: Passives" }).click();
            await bag("Bag 2: Ceramic caps").locator("xpath=./summary").click();
            await tree.getByText("I-3 Single AND gate").waitFor();
            expect(await bag("Bag 2: Ceramic caps").locator("xpath=./summary").textContent())
                .toContain("5 items, 2 unidentified");

            // A name identifies the photo: the flag goes, it stays in its bag.
            await photos.getByText("I-5 (photo, no code)").click();
            await page.locator(".modal").getByText("Photo of a bag with no code").waitFor();
            await page.locator(".modal").getByLabel("Name / description").fill("Mystery caps");
            await page.locator(".modal").getByRole("button", { name: "Save" }).click();
            await photos.waitFor({ state: "detached" });
            await bag("Bag 2: Ceramic caps").getByText("I-5 Mystery caps").waitFor();
            expect(await bag("Bag 2: Ceramic caps").locator("xpath=./summary").textContent())
                .toContain("5 items, 1 unidentified");

            const download = page.waitForEvent("download");
            await page.getByRole("button", { name: "Export CSV" }).click();
            const file = await download;
            expect(file.suggestedFilename()).toMatch(/^qr-sort-\d{4}-\d\d-\d\d-\d{4}\.csv$/);
            const csv = await Bun.file((await file.path())!).text();
            const lines = csv.trim().split("\r\n");
            expect(lines[0]).toStartWith("id,type,value,name,mpn,vendor_pn,bag_qty,count,");
            expect(lines).toHaveLength(6);
            expect(csv).toContain("I-1,resistor,10k,,RC0805FR-0710KL,");
            expect(csv).toContain("I-4,,,,,,,,,,,unknown,unidentified,,Bag 2: Ceramic caps,Box 1: Passives,");
            expect(csv).toContain("I-5,,,Mystery caps,,,,,,,,manual,,,Bag 2: Ceramic caps,Box 1: Passives,");

            // One box on its own: everything is in Box 1 by now, in Bag 2.
            const boxDownload = page.waitForEvent("download");
            await page.getByRole("button", { name: "Export Box 1: Passives as CSV" }).click();
            const boxFile = await boxDownload;
            expect(boxFile.suggestedFilename()).toMatch(/^qr-sort-box-1-\d{4}-\d\d-\d\d-\d{4}\.csv$/);
            expect((await Bun.file((await boxFile.path())!).text()).trim().split("\r\n")).toHaveLength(6);
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("reading a label's printed text from a photo", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Inventory" }).click();
            const png = await page.evaluate(() => {
                const c = document.createElement("canvas");
                c.width = 1400;
                c.height = 320;
                const ctx = c.getContext("2d")!;
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.fillStyle = "#000";
                ctx.font = "40px sans-serif";
                ["DIGI-KEY PART NO.: 296-8286-1-ND", "MANUFACTURER PART NO.: SN74LVC1G08DBVR", "QUANTITY: 25"]
                    .forEach((t, i) => ctx.fillText(t, 40, 80 + i * 90));
                return c.toDataURL("image/png").split(",")[1];
            });
            const file = join(work, "label-text.png");
            await Bun.write(file, Buffer.from(png, "base64"));
            await page.getByLabel("Read text").check();
            await page.getByLabel("Scan a photo").setInputFiles(file);
            const sign = page.locator(".camera .flash.ok");
            await page.getByText(/Saved I-4 SN74LVC1G08DBVR x25/).first().waitFor({ timeout: 45000 });
            expect(await sign.count()).toBe(0); // the camera is off, so the sign is not drawn
            await page.getByRole("button", { name: "Browse" }).click();
            await page.locator(".tree").getByText("Box 1: Passives").click();
            await page.locator(".tree summary").filter({ hasText: "Bag 1: 0805 resistors" }).click();
            await page.locator(".tree").getByText("I-4 SN74LVC1G08DBVR").click();
            const modal = page.locator(".modal");
            expect(await modal.locator("input.mono").first().inputValue()).toBe("SN74LVC1G08DBVR");
            expect(await modal.locator("textarea").inputValue()).toMatch(/^Read from the label text \(DIGIKEY\), \d+% confidence$/);
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 90000);

    test("by hand: nothing to save without a photo or a name; a photo where nothing reads opens the form", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByRole("button", { name: "Add by hand" }).click();
            const draft = page.locator(".panel.draft");
            await draft.getByRole("button", { name: "Save" }).click();
            await page.getByText("Take a photo, or fill in a part number or a name").waitFor();
            await draft.getByRole("button", { name: "Discard" }).click();

            const png = await page.evaluate(() => {
                const c = document.createElement("canvas");
                c.width = 640;
                c.height = 480;
                const ctx = c.getContext("2d")!;
                ctx.fillStyle = "#cfd8dc";
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.fillStyle = "#eceff1";
                ctx.fillRect(160, 120, 320, 240); // a plain bag, nothing printed on it
                return c.toDataURL("image/png").split(",")[1];
            });
            const file = join(work, "plain-bag.png");
            await Bun.write(file, Buffer.from(png, "base64"));
            await page.getByLabel("Scan a photo").setInputFiles(file);
            await draft.getByText("Add by hand").waitFor();
            await draft.locator("img.photo").waitFor();
            expect(await draft.getAttribute("class")).toContain("nocode");
            await draft.getByRole("button", { name: "Save" }).click();
            await page.getByText("1 photo with no code waits to be identified.").waitFor();
            await page.getByText("No code: I-4 in Bag 1: 0805 resistors, unidentified").first().waitFor();
            await page.getByRole("button", { name: "Browse" }).click();
            const photos = page.locator(".tree details.nocode");
            expect(await photos.textContent()).toContain("I-4 (photo, no code) unidentifiedBag 1: 0805 resistors");
            await photos.locator("img.thumb").waitFor();
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("values in the lists, sorting by type in a bag and in a whole box", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            await page.getByRole("button", { name: "Browse" }).click();
            const tree = page.locator(".tree");
            await tree.locator("summary").filter({ hasText: "Box 1: Passives" }).click();
            const bag1 = tree.locator("xpath=.//details[summary[contains(., 'Bag 1: 0805 resistors')]]");
            await bag1.locator("xpath=./summary").click();
            const firstTitle = () => bag1.locator("li .title").first().textContent();
            await bag1.getByText("I-1 10k RC0805FR-0710KL").waitFor();
            expect(await firstTitle()).toBe("I-1 10k RC0805FR-0710KL");
            await page.getByLabel("Sort items").selectOption("type");
            await bag1.locator("li .title").first().filter({ hasText: "I-2 1k" }).waitFor();
            expect(await bag1.locator("li .title").allTextContents()).toEqual(["I-2 1k RC0805FR-071KL", "I-1 10k RC0805FR-0710KL"]);
            // The whole box in one list: drawn once opened, in the same order, each with its bag.
            const parts = tree.locator("details.box-parts").first();
            expect(await parts.locator("li").count()).toBe(0);
            await parts.locator("summary").click();
            await parts.locator("li").first().waitFor();
            expect(await parts.locator("li .title").allTextContents()).toEqual(["I-2 1k RC0805FR-071KL", "I-1 10k RC0805FR-0710KL"]);
            expect(await parts.locator("li").first().textContent()).toContain("Bag 1: 0805 resistors");
            await shot(page, "sorted-by-type");
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.locator(".list").last().getByText("I-1 10k RC0805FR-0710KL").waitFor();
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("marker color: picked in a picture, isolated, and a count written in it read on a scan", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            // A bag: pink plastic, a printed label, and "37" written on it in red.
            const bagPng = await page.evaluate(() => {
                const c = document.createElement("canvas");
                c.width = 800;
                c.height = 500;
                const ctx = c.getContext("2d")!;
                ctx.fillStyle = "#f8bccb";
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.fillStyle = "#fff";
                ctx.fillRect(40, 40, 440, 200);
                ctx.fillStyle = "#111";
                ctx.font = "28px sans-serif";
                ["DIGI-KEY PART NO.: 296-8286-1-ND", "QTY: 100"].forEach((t, i) => ctx.fillText(t, 60, 100 + i * 50));
                ctx.fillStyle = "#c81e1e";
                ctx.font = "bold 150px sans-serif";
                ctx.fillText("37", 520, 420);
                return c.toDataURL("image/png").split(",")[1];
            });
            const bagFile = join(work, "marker-bag.png");
            await Bun.write(bagFile, Buffer.from(bagPng, "base64"));
            await page.getByRole("button", { name: "Settings" }).click();
            const panel = page.locator(".panel.marker");
            await panel.getByLabel("Choose a picture").setInputFiles(bagFile);
            const pick = panel.locator("canvas.marker-pick");
            await pick.waitFor();
            // A pixel well inside the red writing: red all around it.
            const spot = await pick.evaluate((c: HTMLCanvasElement) => {
                const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
                const red = (x: number, y: number) => {
                    const i = (y * c.width + x) * 4;
                    return d[i] > 170 && d[i + 1] < 70 && d[i + 2] < 70;
                };
                for (let y = 4; y < c.height - 4; y++) {
                    for (let x = 4; x < c.width - 4; x++) {
                        if (red(x, y) && red(x - 4, y) && red(x + 4, y) && red(x, y - 4) && red(x, y + 4)) {
                            return { x: (x + 0.5) / c.width, y: (y + 0.5) / c.height };
                        }
                    }
                }
                return null;
            });
            expect(spot).not.toBeNull();
            const box = (await pick.boundingBox())!;
            await pick.click({ position: { x: spot!.x * box.width, y: spot!.y * box.height } });
            await panel.locator(".swatch").waitFor();
            // Only the writing is left in the second picture: no pink bag, no black print.
            const preview = panel.locator("canvas.marker-preview");
            await page.waitForTimeout(300);
            const kept = await preview.evaluate((c: HTMLCanvasElement) => {
                const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
                let ink = 0;
                let pink = 0;
                let dark = 0;
                for (let i = 0; i < d.length; i += 4) {
                    const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
                    ink += Number(r > 150 && g < 100 && b < 100);
                    pink += Number(r > 230 && g > 170 && g < 240 && b > 180 && b < 245);
                    dark += Number(r < 80 && g < 80 && b < 80);
                }
                return { ink, pink, dark };
            });
            expect(kept.ink).toBeGreaterThan(1000);
            expect(kept.pink).toBeLessThan(50);
            expect(kept.dark).toBeLessThan(50);
            await shot(page, "marker");
            await panel.getByRole("button", { name: "Read count" }).click();
            const result = panel.locator(".badge[role=status]");
            await result.waitFor({ timeout: 45000 });
            expect(await result.textContent()).toMatch(/^Read 37 at \d+% confidence$/);

            // A scanned bag with 52 written next to its code: the count comes from the marker.
            await panel.getByLabel("Read the count written in this color when a bag is saved").check();
            // DK_OLD is a rectangular symbol, 66 by 26 modules: 396 by 156 pixels at scale 6.
            const code = await writeBarcode(DK_OLD, { format: "DataMatrix", scale: 6 });
            const codeB64 = Buffer.from(await code.image!.arrayBuffer()).toString("base64");
            const scanPng = await page.evaluate(async (b64: string) => {
                const img = new Image();
                img.src = `data:image/png;base64,${b64}`;
                await img.decode();
                const c = document.createElement("canvas");
                c.width = 900;
                c.height = 500;
                const ctx = c.getContext("2d")!;
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.drawImage(img, 40, 40);
                ctx.fillStyle = "#c81e1e";
                ctx.font = "bold 150px sans-serif";
                ctx.fillText("52", 560, 400);
                return c.toDataURL("image/png").split(",")[1];
            }, codeB64);
            const scanFile = join(work, "marker-scan.png");
            await Bun.write(scanFile, Buffer.from(scanPng, "base64"));
            await page.getByRole("button", { name: "Inventory" }).click();
            await page.getByLabel("Scan a photo").setInputFiles(scanFile);
            await page.getByText("Saved I-4 SN74LVC1G08DBVR x10").first().waitFor({ timeout: 20000 });
            const counted = page.getByText(/^(Count \d+ read from the marker for I-4|Marker count .*|Reading the marker failed.*)$/);
            await counted.first().waitFor({ timeout: 45000 });
            expect(await counted.first().textContent()).toBe("Count 52 read from the marker for I-4");
            const row = page.locator(".list").last().locator("li").filter({ hasText: "I-4" });
            await row.getByText("x52/10").waitFor();
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 120000);

    test("a photo turned and cropped, a sideways count read once turned, and counts read for many bags", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            await loadSample(page, site.url);
            // The red marker of the marker test, as picking it there stores it.
            await page.evaluate((marker) => {
                const key = "qr-sort.settings";
                localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), marker }));
            }, tuneFor([200, 30, 30]));
            await page.reload();
            // Bags with a printed label and a count in red: 37 written up the side, 52 written across.
            const picture = (written: string, sideways: boolean) => page.evaluate(([text, turned]) => {
                const c = document.createElement("canvas");
                c.width = 800;
                c.height = 500;
                const ctx = c.getContext("2d")!;
                ctx.fillStyle = "#f8bccb";
                ctx.fillRect(0, 0, c.width, c.height);
                ctx.fillStyle = "#fff";
                ctx.fillRect(40, 40, 440, 200);
                ctx.fillStyle = "#111";
                ctx.font = "28px sans-serif";
                ctx.fillText("DIGI-KEY PART NO.: 296-8286-1-ND", 60, 100);
                ctx.fillStyle = "#c81e1e";
                ctx.font = "bold 150px sans-serif";
                ctx.save();
                ctx.translate(turned ? 680 : 520, turned ? 420 : 420);
                ctx.rotate(turned ? -Math.PI / 2 : 0);
                ctx.fillText(text as string, 0, 0);
                ctx.restore();
                return c.toDataURL("image/png").split(",")[1];
            }, [written, sideways] as const);
            const file = async (name: string, b64: string) => {
                const path = join(work, name);
                await Bun.write(path, Buffer.from(b64, "base64"));
                return path;
            };
            const addByHand = async (name: string, photo: string, count: string) => {
                await page.getByRole("button", { name: "Add by hand" }).click();
                const draft = page.locator(".panel.draft");
                await draft.getByLabel("Choose photo").setInputFiles(photo);
                await draft.locator("img.photo").waitFor();
                await draft.getByLabel("Name / description").fill(name);
                await draft.getByLabel("Current count").fill(count);
                await draft.getByRole("button", { name: "Save" }).click();
                await draft.waitFor({ state: "detached" });
            };
            await page.getByRole("button", { name: "Inventory" }).click();
            await addByHand("Sideways", await file("sideways-37.png", await picture("37", true)), "");
            await addByHand("Upright", await file("upright-52.png", await picture("52", false)), "10");

            // The sideways count: turned upright in the editor and read there, then the photo cropped and kept.
            const recent = page.locator(".list").last();
            await recent.locator("li").filter({ hasText: "I-4" }).getByRole("button", { name: "Open" }).click();
            const dialog = page.locator(".modal").first();
            await dialog.getByRole("button", { name: "Edit photo" }).click();
            const editor = page.locator(".modal").last();
            const canvas = editor.locator("canvas.photo-edit");
            await canvas.waitFor();
            await page.waitForFunction(() => (document.querySelector("canvas.photo-edit") as HTMLCanvasElement).width === 800);
            await editor.getByRole("button", { name: "Rotate right" }).click();
            await page.waitForFunction(() => (document.querySelector("canvas.photo-edit") as HTMLCanvasElement).width === 500);
            await editor.getByRole("button", { name: "Read count", exact: true }).click();
            await page.getByText(/^Read 37 at \d+% confidence: check it, then save$/).waitFor({ timeout: 45000 });
            expect(await dialog.getByLabel("Current count").inputValue()).toBe("37");
            const box = (await canvas.boundingBox())!;
            await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.95, { steps: 5 });
            await page.mouse.up();
            expect(await editor.getByRole("button", { name: "Clear crop" }).isEnabled()).toBe(true);
            await shot(page, "photo-edit");
            await editor.getByRole("button", { name: "Save photo" }).click();
            await page.getByText("New photo for I-4").waitFor();
            // The photo shown is the new one: turned (taller than wide) and cropped to 90% each way.
            await page.waitForFunction(() => {
                const img = document.querySelector(".modal img.photo") as HTMLImageElement | null;
                return !!img && img.naturalWidth === 450 && img.naturalHeight === 720;
            });
            await dialog.getByRole("button", { name: "Save" }).click();
            await page.getByText("Saved I-4 Sideways").waitFor();

            // Every bag at once: the photos are read in turn; the count that differs is ticked and saved.
            await page.getByRole("button", { name: "Read counts" }).click();
            const run = page.locator(".modal");
            await run.getByText("Read 2 of 2 photos.").waitFor({ timeout: 60000 });
            expect(await run.textContent()).toContain("3 bags have no photo.");
            expect(await run.getByLabel("Use the count read for I-4").isChecked()).toBe(false);
            expect(await run.getByLabel("Use the count read for I-5").isChecked()).toBe(true);
            expect(await run.locator("li").filter({ hasText: "I-5" }).locator(".badge").textContent()).toBe("10 -> 52");
            await shot(page, "read-counts");
            await run.getByRole("button", { name: "Save 1 counts" }).click();
            await page.getByText("Saved 1 counts").waitFor();
            await page.getByRole("button", { name: "Inventory" }).click();
            await recent.locator("li").filter({ hasText: "I-5" }).getByText("x52").waitFor();

            // The same for an edit-mode selection.
            await page.getByRole("button", { name: "Browse", exact: true }).click();
            await page.getByRole("button", { name: "Edit mode" }).click();
            await page.locator(".edit-list li.bag").filter({ hasText: "Bag 1: 0805 resistors" }).click();
            await page.locator(".selection-bar").getByRole("button", { name: "Read counts" }).click();
            await page.locator(".modal h2").filter({ hasText: "Read counts: the selection" }).waitFor();
            await page.locator(".modal").getByRole("button", { name: "Close" }).first().click();
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 150000);

    test("importing a Drive folder and a CSV file; importing the folder again adds nothing", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        try {
            // The Drive Worker itself, on another origin, holding what the Drive script sent.
            const kv = new Map([["drive", JSON.stringify({ ok: true, folder: "F1", read: "2026-10-31T20:00:00.000Z",
                errors: [], ignored: ["notes.docx"], tables: [
                    { name: "Order 1.csv", kind: "csv", csv: "Index,Quantity,Part Number,Manufacturer Part Number,"
                        + "Description\r\n1,100,311-10KARCT-ND,RC0805FR-0710KL,RES 10K OHM 1% 1/8W 0805\r\n" },
                    { name: "Stock", kind: "sheet", rows: [["MPN", "Bag", "Box", "Shelf"],
                        ["GRM188R71H104KA93D", "Caps", "Box 1: Passives", "Left wall"]] },
                ] })]]);
            const env: Env = { PUSH_SECRET: "push-s3cret", READ_TOKEN: "s3cret", SNAPSHOT: {
                get: async (k) => kv.get(k) ?? null,
                put: async (k, v) => {
                    kv.set(k, v);
                },
            } };
            const asked: string[] = [];
            await page.route("https://qr-sort-drive.lab.workers.dev/**", async (route) => {
                const req = route.request();
                asked.push(`${req.method()} ${req.url()} ${(await req.headerValue("authorization")) ?? ""}`.trim());
                const r = await worker.fetch(new Request(req.url(), { method: req.method(),
                    headers: await req.allHeaders() }), env);
                return route.fulfill({ status: r.status, headers: Object.fromEntries(r.headers), body: await r.text() });
            });
            await page.goto(`${site.url}/#settings`);
            const panel = page.locator(".panel").filter({ has: page.getByRole("heading", { name: "Import" }) });
            await page.getByLabel("Drive Worker URL").fill("https://qr-sort-drive.lab.workers.dev");
            await page.getByLabel("Read token").fill("s3cret");
            await page.getByRole("button", { name: "Import from Drive" }).click();
            await panel.getByText("2 items added, 0 imported before, 0 rows skipped; made 1 shelf, 1 box, 2 bags")
                .waitFor();
            expect(asked.filter((a) => a.startsWith("GET")))
                .toEqual(["GET https://qr-sort-drive.lab.workers.dev/api/drive Bearer s3cret"]);
            await panel.getByText(/folder as read/).waitFor();
            await panel.getByText("notes.docx: not a CSV file or Google Sheet").waitFor();
            await shot(page, "import");
            await page.getByRole("button", { name: "Import from Drive" }).click();
            await panel.getByText("0 items added, 2 imported before, 0 rows skipped").waitFor();
            await page.getByLabel("Import CSV file").setInputFiles({ name: "extra.csv", mimeType: "text/csv",
                buffer: Buffer.from("mpn,bag\nSN74LVC1G08DBVR,Caps\n") });
            await panel.getByText("1 item added, 0 imported before, 0 rows skipped").waitFor();

            await page.getByRole("button", { name: "Browse" }).click();
            const tree = page.locator(".tree");
            await tree.locator("summary").filter({ hasText: "Box 1: Passives" }).click();
            const caps = tree.locator("xpath=.//details[summary[contains(., 'Bag 2: Caps')]]");
            await caps.locator("xpath=./summary").click();
            await caps.getByText("100nF GRM188R71H104KA93D").waitFor();
            await caps.getByText("SN74LVC1G08DBVR").waitFor();
            const order = tree.locator("xpath=.//details[summary[contains(., 'Bag 1: Order 1.csv')]]");
            await order.locator("xpath=./summary").click();
            await order.getByText("10k RES 10K OHM 1% 1/8W 0805").waitFor();
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);

    test("inside the Android app: labels and files go through the app, its api on the page's origin", async () => {
        const errors: string[] = [];
        const { browser, page } = await launch(await clip("qrsort:box:1", "QRCode"), errors);
        const prints: { url: string; body: string | null }[] = [];
        try {
            // What the app's WebView puts on the page, recording each call.
            await page.addInitScript(() => {
                const w = window as unknown as { calls: { staged: string[]; saved: string[][] }; QrSortNative: object };
                w.calls = { staged: [], saved: [] };
                w.QrSortNative = {
                    stage: (png: string) => String(w.calls.staged.push(png)),
                    saveFile: (name: string, mime: string, b64: string) => void w.calls.saved.push([name, mime, b64]),
                };
            });
            await page.route("**/api/**", async (route) => {
                const req = route.request();
                const path = new URL(req.url()).pathname;
                if (path === "/api/printer") {
                    await route.fulfill({ json: { ok: true, transport: "bluetooth", label_mm: [40, 30] } });
                } else if (path === "/api/print" && req.method() === "POST") {
                    prints.push({ url: req.url(), body: req.postData() });
                    await route.fulfill({ json: { ok: true, label_mm: [40, 30] } });
                } else {
                    await route.fulfill({ json: { ok: true, attached: false, port: null } });
                }
            });
            await loadSample(page, site.url);
            const settings = await page.locator("main").textContent();
            expect(settings).toContain("This phone prints over Bluetooth");
            expect(settings).not.toContain("Print bridge URL");
            expect(settings).not.toContain("Status LED");

            await page.getByRole("button", { name: "Browse" }).click();
            const tree = page.locator(".tree");
            await tree.getByText("Box 1: Passives").click();
            await tree.locator("summary").filter({ hasText: "Bag 1: 0805 resistors" }).waitFor();
            await tree.getByRole("button", { name: "Label" }).first().click();
            const modal = page.locator(".modal");
            await modal.getByText("read from the printer over bluetooth").waitFor();
            expect(await modal.textContent()).not.toContain("tprint.py");
            await modal.getByRole("button", { name: "Print" }).click();
            await page.getByText("Printed the label for Box 1").waitFor();
            expect(prints).toEqual([{ url: `${site.url}/api/print?density=4&label=1`, body: null }]);
            const calls = () => page.evaluate(() => (window as unknown as { calls: { staged: string[]; saved: string[][] } }).calls);
            const staged = (await calls()).staged;
            expect(staged).toHaveLength(1);
            const read = await readBarcodes(new Uint8Array(Buffer.from(staged[0].split(",")[1], "base64")), { formats: ["QRCode"] });
            expect(read.map((r) => r.text)).toEqual(["qrsort:box:1"]);

            await modal.getByRole("button", { name: "Download PNG" }).click();
            await page.waitForFunction(() => (window as unknown as { calls: { saved: unknown[] } }).calls.saved.length === 1);
            await modal.getByRole("button", { name: "Close" }).click();
            await page.getByRole("button", { name: "Export CSV" }).click();
            await page.waitForFunction(() => (window as unknown as { calls: { saved: unknown[] } }).calls.saved.length === 2);
            const [png, csv] = (await calls()).saved;
            expect(png.slice(0, 2)).toEqual(["box-1.png", "image/png"]);
            expect(Buffer.from(png[2], "base64").subarray(1, 4).toString()).toBe("PNG");
            expect(csv[0]).toMatch(/^qr-sort-.*\.csv$/);
            expect(csv[1]).toBe("text/csv");
            expect(Buffer.from(csv[2], "base64").toString()).toContain("0805 resistors");
        } finally {
            await browser.close();
        }
        expect(errors).toEqual([]);
    }, 60000);
});
