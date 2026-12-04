// Phone layout of a card: decision as a status pill, the full-size shot viewer, the comparison toolbar.
// Needs Playwright. Run with the other tests: node --test "server/*.test.mjs"
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { renderBoard } from "./render.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = await mkdtemp(path.join(tmpdir(), "ux-mobile-"));
const browser = await chromium.launch();

// A desktop-sized 2x shot: 800 CSS px wide, so on a phone it only fits shrunk.
for (const [name, color] of [["before", "#c33"], ["after", "#3c3"]]) {
	const p = await browser.newPage({ viewport: { width: 800, height: 200 }, deviceScaleFactor: 2 });
	await p.setContent(`<body style="margin:0;background:${color}"></body>`);
	await p.screenshot({ path: path.join(dir, `${name}.png`) });
	await p.close();
}
const data = {
	title: "Phone", lead: "", groups: { ui: "UI" },
	items: [
		{ id: "ui-a", group: "ui", kind: "image", page: "Home", route: "/", element: "Hero", severity: "high", problem: "p", change: "c", before: "before.png", after: "after.png", bw: 1600, bh: 400, aw: 1600, ah: 400, scale: 2 },
		{ id: "ui-b", group: "ui", kind: "image", page: "Home", route: "/", element: "Nav", problem: "p", change: "c", before: "before.png", after: "after.png", bw: 1600, bh: 400, aw: 1600, ah: 400, scale: 2 },
	],
};
const file = path.join(dir, "index.html");
await writeFile(file, renderBoard(await readFile(path.join(here, "board.template.html"), "utf8"), data));

const open = async (width, height = 844) => {
	const page = await browser.newPage({ viewport: { width, height } });
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	// An in-memory db, so votes from the docked bar reach the card as they would on a served board.
	await page.addInitScript(() => {
		const store = { decisions: new Map(), comments: new Map(), state: new Map() };
		const listeners = { decisions: [], comments: [], state: [] };
		const snap = (name) => ({ docs: [...store[name]].map(([id, d]) => ({ id, data: () => d })), metadata: { fromCache: false } });
		const emit = (name) => queueMicrotask(() => listeners[name].forEach((f) => f(snap(name))));
		const coll = (name) => ({
			orderBy: () => coll(name),
			doc: (id) => ({ set: async (d) => { store[name].set(id, d); emit(name); }, delete: async () => { store[name].delete(id); emit(name); } }),
			add: async (d) => { store[name].set(String(Math.random()), d); emit(name); },
			onSnapshot: (next) => { listeners[name].push(next); queueMicrotask(() => next(snap(name))); return () => {}; },
		});
		const user = { id: async () => "u_me", can: async () => true, canEdit: async () => false, me: async () => ({ id: "u_me", color: "" }), profiles: async () => ({}) };
		window.claude = { use: async (n) => (n === "db" ? { collection: coll } : n === "user" ? user : null) };
	});
	await page.goto(`file://${file}`);
	await page.locator("#ui-a .dec button").first().waitFor({ state: "attached" });
	await page.evaluate(() => Promise.all([...document.images].map((i) => ((i.loading = "eager"), i.decode().catch(() => {})))));
	return { page, errors };
};
const shown = (loc) => loc.evaluate((e) => getComputedStyle(e).display !== "none" && e.getClientRects().length > 0);

// Phone: one set of decision buttons (the docked bar); the card shows its decision as a pill.
{
	const { page, errors } = await open(390);
	const card = page.locator("#ui-a");
	assert.equal(await shown(card.locator(".dec")), false, "no decision buttons inside the card on a phone");
	const pill = card.locator(".pill");
	assert.ok(await shown(pill), "the card shows its decision as a pill");
	assert.equal((await pill.textContent()).trim(), "Open");
	await card.scrollIntoViewIfNeeded();
	await page.evaluate(() => scrollTo(0, document.getElementById("ui-a").getBoundingClientRect().top + scrollY - 60));
	await page.waitForTimeout(200);
	const apply = await page.locator('.bar-dec [data-bv="yes"]').boundingBox();
	await page.mouse.click(apply.x + apply.width / 2, apply.y + apply.height / 2);
	await page.waitForTimeout(300);
	assert.equal((await pill.textContent()).trim(), "Apply", "a vote from the docked bar shows on the card's pill");
	assert.equal(await pill.getAttribute("data-st"), "yes");
	// Head layout: the pill rides on the title's line, route and severity sit on the next line
	// flush with the title (the status glyph is hidden on a phone, so nothing to indent past).
	const box = (sel) => card.locator(sel).evaluate((e) => e.getBoundingClientRect().toJSON());
	const [h3, pb, route, sev] = await Promise.all([box("h3"), box(".pill"), box(".path"), box(".sev")]);
	assert.ok(pb.top < h3.bottom && pb.bottom > h3.top, "the pill shares the title's line");
	assert.ok(route.top >= h3.bottom - 1, "the route sits under the title");
	assert.equal(Math.round(route.left), Math.round(h3.left), "the route lines up with the title");
	assert.ok(Math.abs(sev.top - route.top) < 4, "severity stays on the route's line");

	// Toolbar: finger-sized segments, Mark as a named icon button, Before/After on the image itself.
	const seg = card.locator(".toolbar .seg button");
	for (const h of await seg.evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().height))) assert.ok(h >= 36, `segment button ${h}px tall`);
	assert.equal(await card.locator(".draw-btn").getAttribute("aria-label"), "Mark a spot");
	assert.equal(await shown(card.locator(".cap")), false, "no separate caption row on a phone");
	assert.ok((await shown(card.locator(".tag.l"))) && (await shown(card.locator(".tag.r"))), "Before and After label the image corners");

	// Viewer: the shot at its real size, wider than the phone, so it scrolls sideways.
	const zoom = card.locator("[data-zoom]");
	await zoom.click();
	const dialog = page.locator("#viewer");
	assert.ok(await dialog.isVisible(), "the full-size button opens the viewer");
	assert.equal(await dialog.getAttribute("role"), "dialog");
	assert.equal(await dialog.getAttribute("aria-modal"), "true");
	assert.equal(await page.evaluate(() => document.activeElement.matches("#viewer [data-vclose]")), true, "focus moves to Close");
	const img = page.locator("#v-img");
	assert.equal(await img.evaluate((i) => Math.round(i.getBoundingClientRect().width)), 800, "shown at its CSS size, not shrunk");
	assert.ok(await page.locator(".v-scroll").evaluate((s) => s.scrollWidth > s.clientWidth), "pans sideways");
	assert.match(await img.getAttribute("src"), /after\.png$/, "the slider opens on After");
	await page.locator('#viewer [data-vs="before"]').click();
	assert.match(await img.getAttribute("src"), /before\.png$/, "the toggle swaps to Before");
	assert.equal(await page.locator(".shell").evaluate((e) => e.inert), true, "the page behind is inert");
	await page.keyboard.press("j");
	await page.keyboard.press("a");
	await page.waitForTimeout(200);
	assert.equal((await page.locator("#ui-b .pill").textContent()).trim(), "Open", "board keys do nothing while the viewer is open");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(200);
	assert.equal(await dialog.isVisible(), false, "Esc closes the viewer");
	assert.equal(await page.evaluate(() => document.activeElement.matches("#ui-a [data-zoom]")), true, "focus returns to the button that opened it");

	// Side by side opens the viewer too.
	await card.locator('.seg button[data-m="side"]').click();
	await zoom.click();
	assert.ok(await dialog.isVisible(), "the viewer opens from side by side");
	await page.locator("#viewer [data-vclose]").click();
	await page.waitForTimeout(200);
	assert.equal(await dialog.isVisible(), false, "Close closes the viewer");
	assert.deepEqual(errors, []);
	await page.close();
}

// Desktop keeps the decision buttons in the card header; the phone-only parts stay hidden.
{
	const { page } = await open(1280, 900);
	assert.ok(await shown(page.locator("#ui-a .dec")), "decision buttons in the card on desktop");
	assert.equal(await shown(page.locator("#ui-a .pill")), false);
	assert.equal(await shown(page.locator("#ui-a [data-zoom]")), false);
	await page.close();
}

// No sideways scroll on the narrowest phones.
for (const width of [320, 390]) {
	const { page } = await open(width);
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `no sideways scroll at ${width}px`);
	await page.close();
}
await browser.close();
