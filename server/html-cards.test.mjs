// Live HTML cards (ADR-0008): build checks and copies the files, the page shows them as two sandboxed
// iframes under the slider, and without a sign-in they become WebP shots. Needs Playwright.
// Run with the other tests: node --test "server/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright";
import { buildBoard, htmlToImages } from "./board.mjs";
import { renderBoard } from "./render.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = await mkdtemp(path.join(tmpdir(), "html-cards-"));
const proto = path.join(dir, "ui", "proto");
await mkdir(proto, { recursive: true });
// A button on each side of the divider: Before's on the left half, After's on the right half.
const frame = (color, left, label) => `<!doctype html><body style="margin:0;background:${color}"><button id="b" style="position:absolute;left:${left}px;top:10px;width:100px;height:40px" onclick="this.textContent='clicked'">${label}</button></body>`;
await writeFile(path.join(proto, "live-before.html"), frame("#c33", 10, "before"));
await writeFile(path.join(proto, "live-after.html"), frame("#3c3", 280, "after"));
await writeFile(path.join(proto, "big.html"), "x".repeat(256 * 1024 + 1));
await writeFile(path.join(dir, "board.json"), JSON.stringify({ title: "Live", lead: "", scale: 2, groups: { ui: "UI" } }));
const live = (id, extra) => ({ id, kind: "html", element: id, problem: "p", change: "c", before: "proto/live-before.html", after: "proto/live-after.html", ...extra });
await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([
	live("ui-live", { viewport: "mobile", h: 300 }),
	live("ui-desk"),
	live("ui-missing", { after: "proto/nope.html" }),
	live("ui-big", { before: "proto/big.html" }),
	live("ui-tall", { h: "300px" }),
]));

const browser = await chromium.launch();
after(() => browser.close());
const built = await buildBoard(dir);
const out = (...p) => path.join(dir, "out", ...p);

test("build copies an html card's files and sizes it from its viewport and h", async () => {
	const errors = built.errors.join("\n");
	assert.match(errors, /ui-missing: missing HTML file proto\/nope\.html/);
	assert.match(errors, /ui-big: proto\/big\.html is over 256 KB/);
	assert.match(errors, /ui-tall: h must be a height in pixels/);
	const items = JSON.parse(await readFile(out("board.json"), "utf8")).items;
	assert.deepEqual(items.map(({ id, kind, before, after, w, h }) => ({ id, kind, before, after, w, h })), [
		{ id: "ui-live", kind: "html", before: "html/ui-live-before.html", after: "html/ui-live-after.html", w: 390, h: 300 },
		{ id: "ui-desk", kind: "html", before: "html/ui-desk-before.html", after: "html/ui-desk-after.html", w: 1280, h: 600 },
	], "mobile is 390px wide, anything else 1280px; 600px tall unless h says otherwise");
	assert.equal(await readFile(out("html", "ui-live-after.html"), "utf8"), frame("#3c3", 280, "after"), "uploaded as written");
});

test("an html card is two sandboxed iframes under the slider, and the board names the HTML's author", async () => {
	const data = JSON.parse(await readFile(out("board.json"), "utf8"));
	const file = out("by.html");
	await writeFile(file, renderBoard(await readFile(path.join(here, "board.template.html"), "utf8"), { ...data, htmlBy: "alice" }));
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(`file://${file}`);
	const card = page.locator("#ui-live");
	assert.equal(await card.locator("iframe").count(), 2);
	assert.deepEqual(await card.locator("iframe").evaluateAll((fs) => fs.map((f) => f.getAttribute("sandbox"))), ["allow-scripts", "allow-scripts"], "no same origin, forms, popups or navigation even before the server's CSP");
	assert.equal(await card.locator('.compare input[type="range"]').count(), 1, "the slider is over them");
	assert.equal(await card.locator(".draw-btn").count(), 0, "marks are drawn on shots; a live page has none");
	assert.equal(await page.locator("#html-by").textContent(), "HTML by @alice");
	assert.ok(await page.locator("#html-by").isVisible());

	// 1280px of desktop page fit the board's column instead of being cut off.
	const desk = page.locator("#ui-desk");
	const [cmp, ifr] = await Promise.all([desk.locator(".compare").boundingBox(), desk.locator("iframe.after").boundingBox()]);
	assert.ok(cmp.width < 1280, `the column is narrower than the page, ${cmp.width}`);
	assert.ok(Math.abs(ifr.width - cmp.width) < 1 && Math.abs(ifr.height - (cmp.width * 600) / 1280) < 1, `scaled to fit: ${ifr.width}x${ifr.height} in ${cmp.width}`);
	assert.deepEqual(errors, []);

	await page.goto(`file://${out("index.html")}`);
	assert.equal(await page.locator("#html-by").isVisible(), false, "a board without an author shows no line");
	await page.close();
});

test("each frame takes clicks where it shows, and the handle moves the divider", async () => {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	await page.goto(`file://${out("index.html")}`);
	const card = page.locator("#ui-live");
	const box = await card.locator(".compare").boundingBox();
	await card.locator('.seg [data-m="after"]').click();
	await page.mouse.click(box.x + 60, box.y + 30);
	assert.equal(await card.frameLocator("iframe.before").locator("#b").textContent(), "before", "in After mode the whole card is After: Before's button is out of reach");
	await card.locator('.seg [data-m="split"]').click();
	await page.mouse.click(box.x + 60, box.y + 30);
	assert.equal(await card.frameLocator("iframe.before").locator("#b").textContent(), "clicked", "Before, left of the divider");
	await page.mouse.click(box.x + 330, box.y + 30);
	assert.equal(await card.frameLocator("iframe.after").locator("#b").textContent(), "clicked", "After, right of the divider");

	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 });
	await page.mouse.up();
	assert.equal(await card.locator('.compare input[type="range"]').inputValue(), "80");
	await page.close();
});

test("without a sign-in, html cards become WebP shots of the same frame at 2x", async () => {
	await htmlToImages(dir);
	const items = JSON.parse(await readFile(out("board.json"), "utf8")).items;
	assert.deepEqual(items.map(({ id, kind, before, bw, bh, aw, ah, scale, w }) => ({ id, kind, before, bw, bh, aw, ah, scale, w })), [
		{ id: "ui-live", kind: "image", before: "img/ui-live-before.webp", bw: 780, bh: 600, aw: 780, ah: 600, scale: 2, w: undefined },
		{ id: "ui-desk", kind: "image", before: "img/ui-desk-before.webp", bw: 2560, bh: 1200, aw: 2560, ah: 1200, scale: 2, w: undefined },
	]);
	assert.ok(existsSync(out("img", "ui-live-after.webp")));
	assert.equal(existsSync(out("html")), false, "no HTML left to upload");
	assert.match(await readFile(out("index.html"), "utf8"), /"kind":"image"/, "the local preview matches what goes up");
});
