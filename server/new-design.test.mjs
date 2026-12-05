// Boards for a design made from scratch: cards with only the proposal (no "before"), built,
// shown and read back. Needs Playwright. Run with the other tests: node --test "server/*.test.mjs"
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { buildBoard, getDecisions } from "./board.mjs";

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser?.close());

// A review dir with one group "ui" and the given manifest; PNGs are made by name (2x, 300x100 CSS).
async function reviewDir(items, pngs = []) {
	const dir = await mkdtemp(path.join(tmpdir(), "new-design-"));
	await mkdir(path.join(dir, "ui", "shots"), { recursive: true });
	for (const name of pngs) {
		const p = await browser.newPage({ viewport: { width: 300, height: 100 }, deviceScaleFactor: 2 });
		await p.setContent('<body style="margin:0;background:#3c3"></body>');
		await p.screenshot({ path: path.join(dir, "ui", "shots", `${name}.png`) });
		await p.close();
	}
	await writeFile(path.join(dir, "board.json"), JSON.stringify({ title: "New", lead: "", scale: 2, groups: { ui: "UI" } }));
	await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify(items));
	return dir;
}
const fresh = { id: "ui-home", element: "Home screen", problem: "There is no home screen yet.", change: "A first home screen.", after: "shots/home.png" };
const copy = { id: "ui-hero", kind: "text", element: "Hero line", problem: "No hero text yet.", change: "A hero line.", after: "Ship reviewed UI" };

// The local preview with an in-memory db, so marks can be drawn and read back as the board saves them.
async function preview(dir) {
	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.addInitScript(() => {
		const store = (window.__store = { decisions: new Map(), comments: new Map(), state: new Map() });
		const listeners = { decisions: [], comments: [], state: [] };
		let seq = 0;
		const snap = (name) => ({ docs: [...store[name]].map(([id, d]) => ({ id, data: () => d })), metadata: { fromCache: false } });
		const emit = (name) => queueMicrotask(() => listeners[name].forEach((f) => f(snap(name))));
		const coll = (name) => ({
			orderBy: () => coll(name),
			doc: (id) => ({ set: async (d) => { store[name].set(id, d); emit(name); }, delete: async () => { store[name].delete(id); emit(name); } }),
			add: async (d) => { const id = `c${++seq}`; store[name].set(id, d); emit(name); return { id }; },
			onSnapshot: (next) => { listeners[name].push(next); queueMicrotask(() => next(snap(name))); return () => {}; },
		});
		const user = { id: async () => "u_me", can: async () => true, canEdit: async () => false, me: async () => ({ id: "u_me", color: "" }), profiles: async () => ({}) };
		window.claude = { use: async (n) => (n === "db" ? { collection: coll } : n === "user" ? user : null) };
	});
	await page.goto(`file://${path.join(dir, "out", "index.html")}`);
	await page.waitForTimeout(300);
	return { page, errors };
}

test("cards with only the proposal build; the proposal itself is still required", async () => {
	const dir = await reviewDir([fresh, copy, { ...copy, id: "ui-empty", after: undefined }], ["home"]);
	const r = await buildBoard(dir);
	assert.deepEqual(r.errors, ["ui-empty: text item needs an after string"]);
	assert.deepEqual(r.warnings, [], "a single shot has nothing to line up with");
	const items = JSON.parse(await readFile(path.join(dir, "out", "board.json"), "utf8")).items;
	assert.deepEqual(items.map((i) => [i.id, i.before, i.bw, i.after]), [
		["ui-home", undefined, undefined, "img/ui-home-after.webp"],
		["ui-hero", undefined, undefined, "Ship reviewed UI"],
	]);
	assert.deepEqual(await readdir(path.join(dir, "out", "img")), ["ui-home-after.webp"], "only the proposal is encoded");
});

test("a card without before shows the proposal alone, and marks go on it", async () => {
	const dir = await reviewDir([fresh, copy], ["home"]);
	await buildBoard(dir);
	const { page, errors } = await preview(dir);
	const art = page.locator("#ui-home");
	const shown = await art.evaluate((a) => ({
		mode: a.querySelector(".stage").dataset.mode,
		modes: [...a.querySelectorAll(".seg [data-m]")].map((b) => b.dataset.m),
		shots: [...a.querySelectorAll("img")].filter((i) => i.checkVisibility()).map((i) => i.getAttribute("src")),
		labels: [...a.querySelectorAll(".cap span, .tag, figcaption")].filter((e) => e.checkVisibility()).map((e) => e.textContent),
	}));
	assert.deepEqual(shown, { mode: "after", modes: [], shots: ["img/ui-home-after.webp"], labels: [] }, "no Before, no slider, no comparison labels");
	assert.equal(await page.locator("#ui-hero .textcmp p").count(), 1, "a new text is one column");
	assert.equal(await page.locator("#ui-hero .textcmp").textContent().then((t) => t.includes("Ship reviewed UI")), true);
	assert.equal(await page.locator("#ui-hero .textcmp ins, #ui-hero .textcmp del").count(), 0, "nothing to diff against");

	await art.locator(".draw-btn").click();
	const box = await art.locator('.shot[data-side="after"] .ink').boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	assert.match(await art.locator(".mark-form label").textContent(), /Mark 1 on After/);
	await art.locator(".mark-form textarea").fill("Bigger");
	await art.locator(".mark-form .btn").click();
	await page.waitForTimeout(200);
	const saved = await page.evaluate(() => [...window.__store.comments.values()]);
	assert.deepEqual(saved.map((c) => c.marks.map((m) => m.side)), [["after"]]);

	// The full-size viewer is the phone's way to see a shot.
	await page.setViewportSize({ width: 390, height: 844 });
	await art.locator("[data-zoom]").click();
	assert.deepEqual(await page.locator("#viewer [data-vs]").evaluateAll((bs) => bs.filter((b) => !b.hidden).map((b) => b.dataset.vs)), ["after"], "the full-size viewer offers no Before");
	assert.deepEqual(errors, []);
	await page.close();
});

test("decisions draw marks on the proposal and skip a mark on a side the card does not have", async () => {
	const dir = await reviewDir([fresh], ["home"]);
	await buildBoard(dir);
	const out = await getDecisions(dir, {
		decisions: { "ui-home": { status: "yes" } },
		comments: {
			a: { item: "ui-home", text: "Bigger", at: 1, marks: [{ side: "after", pts: [[0.5, 0.5]] }] },
			b: { item: "ui-home", text: "Stray", at: 2, marks: [{ side: "before", pts: [[0.5, 0.5]] }] },
		},
	});
	assert.deepEqual(out.yes[0].comments.map((c) => c.marks.map((m) => [m.n, m.side, !!m.png])), [[[1, "after", true]], [[2, "before", false]]]);
	assert.deepEqual(await readdir(path.join(dir, "marks")), ["ui-home-after.png"]);
});

// A prototype that runs: a button that changes its own label, everything inline.
const LIVE = '<!doctype html><body style="margin:0"><button id="b">Tap</button><script>b.onclick = () => (b.textContent = "Tapped");</script></body>';
async function liveDir(items, files) {
	const dir = await reviewDir(items, ["home"]);
	await mkdir(path.join(dir, "ui", "proto"), { recursive: true });
	for (const [name, html] of Object.entries(files)) await writeFile(path.join(dir, "ui", "proto", name), html);
	return dir;
}

test("a live prototype loads nothing from outside, needs its proto and a shot, and a shared one is copied once", async () => {
	const live = (id, extra) => ({ ...fresh, id, live: true, proto: "proto/home.html", ...extra });
	const dir = await liveDir(
		[
			live("ui-home"),
			live("ui-home-2"),
			live("ui-leaky", { proto: "proto/leaky.html" }),
			live("ui-noproto", { proto: undefined }),
			{ ...copy, live: true, proto: "proto/home.html" },
			live("ui-huge", { proto: "proto/huge.html" }),
		],
		{
			"home.html": LIVE,
			"leaky.html": '<!doctype html><link rel="stylesheet" href="../../site.css"><script>fetch("https://example.com/x")</script>',
			"huge.html": `<!doctype html><p>${"x".repeat(5 * 2 ** 20)}</p>`,
		},
	);
	const r = await buildBoard(dir);
	assert.equal(r.errors.length, 4, r.errors.join("\n"));
	assert.match(r.errors[0], /^ui-leaky: the live prototype loads [^;]*site\.css[^;]*example\.com\/x[^;]*; inline everything/);
	assert.equal(r.errors[1], "ui-noproto: live needs a proto file");
	assert.equal(r.errors[2], "ui-hero: live needs an image item, with a screenshot of the prototype as after");
	assert.match(r.errors[3], /^ui-huge: the live prototype is 5\.0 MB, at most 5 MB/);
	const items = JSON.parse(await readFile(path.join(dir, "out", "board.json"), "utf8")).items;
	assert.deepEqual(items.map((i) => [i.id, i.live, i.proto]), [
		["ui-home", "proto/ui-home.html", "ui/proto/home.html"],
		["ui-home-2", "proto/ui-home.html", "ui/proto/home.html"],
	]);
	assert.deepEqual(await readdir(path.join(dir, "out", "proto")), ["ui-home.html"], "one upload for a prototype two cards share");
	assert.equal(await readFile(path.join(dir, "out", "proto", "ui-home.html"), "utf8"), LIVE);
});

test("the Live view runs the prototype in a sandbox that cannot reach the board", async () => {
	const dir = await liveDir([{ ...fresh, live: true, proto: "proto/home.html", viewport: "mobile" }, { ...fresh, id: "ui-still" }], { "home.html": LIVE });
	await buildBoard(dir);
	const { page, errors } = await preview(dir);
	assert.equal(await page.locator("#ui-still .live-btn").count(), 0, "only live cards offer it");
	await page.locator("#ui-home .live-btn").click();
	const frame = page.locator("#viewer iframe");
	assert.equal(await frame.getAttribute("sandbox"), "allow-scripts", "scripts run, but in an opaque origin");
	assert.equal(await frame.getAttribute("src"), "proto/ui-home.html");
	assert.equal(await frame.evaluate((f) => Math.round(f.getBoundingClientRect().width)), 390, "a mobile prototype at phone width");
	assert.equal(await page.locator('#viewer [data-vs="live"]').getAttribute("aria-pressed"), "true");
	const inside = page.frameLocator("#viewer iframe");
	await inside.locator("#b").click();
	assert.equal(await inside.locator("#b").textContent(), "Tapped", "the prototype's own script runs");
	const reach = await page.frames()[1].evaluate(() => { try { return parent.document.title; } catch { return "blocked"; } });
	assert.equal(reach, "blocked", "it cannot read or drive the board");

	await page.locator('#viewer [data-vs="after"]').click();
	assert.equal(await page.locator("#viewer iframe").count(), 0, "leaving Live stops the prototype");
	assert.ok(await page.locator("#v-img").isVisible());
	await page.locator('#viewer [data-vs="live"]').click();
	await page.keyboard.press("Escape");
	await page.waitForTimeout(100);
	assert.ok(await page.locator("#viewer").isHidden());
	assert.equal(await page.locator("#viewer iframe").count(), 0, "closing the viewer stops it too");
	assert.deepEqual(errors, []);
	await page.close();
});
