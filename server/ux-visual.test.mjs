// Visual hierarchy of the board: word-diff runs, the card head's route, Past reviews for a deleted
// board and filters that would show nothing. Needs Playwright.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright";
import { renderBoard } from "./render.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = await mkdtemp(path.join(tmpdir(), "ux-visual-"));
const text = (id, before, after, extra = {}) => ({ id, group: "copy", kind: "text", element: id, problem: "p", change: "c", before, after, ...extra });
const data = {
	title: "Visual",
	groups: { copy: "Copy" },
	items: [
		text("copy-rewrite", "Tidewater is a note-taking application with folders", "Write anywhere, offline or not", { route: "<head>", severity: "high" }),
		text("copy-word", "Start your free trial today", "Start your free account today"),
		text("copy-long", "a", "b", { route: "/pricing/", element: "Page title and meta description of the pricing page" }),
	],
};
const file = path.join(dir, "board.html");
await writeFile(file, renderBoard(await readFile(path.join(here, "board.template.html"), "utf8"), data));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// One board the server deleted long ago, as Past reviews remembers it.
await ctx.addInitScript(() => localStorage.setItem("rb:boards", JSON.stringify({
	"https://example.test/b/gone/": { title: "Acme pricing", items: 12, yes: 3, no: 0, discuss: 0, done: null, seen: 1, expires: "2020-01-01T00:00:00Z" },
})));
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`file://${file}`);
await page.waitForTimeout(300);
after(() => browser.close());

// A full rewrite reads as one run per side; a one-word change still marks just that word.
test("a full rewrite is one run per side, a one-word change stays one word", async () => {
	const runs = (id, tag) => page.locator(`#${id} .textcmp ${tag}`).allTextContents();
	assert.deepEqual(await runs("copy-rewrite", "del"), ["Tidewater is a note-taking application with folders"]);
	assert.deepEqual(await runs("copy-rewrite", "ins"), ["Write anywhere, offline or not"]);
	assert.deepEqual(await runs("copy-word", "del"), ["trial"]);
	assert.deepEqual(await runs("copy-word", "ins"), ["account"]);
});

// The card head shows where the change lives, not the agent's internal id.
test("the card head shows the route, not the item id", async () => {
	assert.equal(await page.locator("#copy-rewrite .file-head .path").textContent(), "<head>");
	assert.equal(await page.locator("#copy-word .file-head .path").count(), 0, "no route, no path line");
});

// On a phone the title keeps the first line; the route drops under it.
test("on a phone the route drops under the title", async () => {
	await page.setViewportSize({ width: 390, height: 844 });
	try {
		const head = await page.locator("#copy-long .file-head").evaluate((h) => {
			const r = (s) => h.querySelector(s).getBoundingClientRect();
			return { titleBottom: r("h3").bottom, pathTop: r(".path").top, titleWidth: r("h3").width, headWidth: h.getBoundingClientRect().width };
		});
		assert.ok(head.pathTop >= head.titleBottom - 1, "route sits under the title");
		assert.ok(head.titleWidth > head.headWidth * 0.7, "the title gets the whole first line");
	} finally {
		await page.setViewportSize({ width: 1280, height: 900 });
	}
});

// Filters that would show nothing are off but stay reachable; the active one stays on.
test("filters with no cards are aria-disabled and do nothing", async () => {
	const chip = (f) => page.locator(`.chip[data-f="${f}"]`);
	for (const f of ["yes", "no", "discuss"]) assert.equal(await chip(f).getAttribute("aria-disabled"), "true", `${f} has no cards`);
	assert.notEqual(await chip("all").getAttribute("aria-disabled"), "true");
	assert.equal(await chip("no").evaluate((b) => b.disabled), false, "kept in the Tab order");
	// force: Playwright itself refuses to click an aria-disabled button; a user's click still lands.
	await chip("no").click({ force: true });
	assert.equal(await chip("all").getAttribute("aria-pressed"), "true", "a filter with no cards does nothing");
	assert.equal(await page.locator("article.item").count(), 3);
});

// Past reviews: a board the server deleted says so, with no progress or keep-until date.
test("Past reviews says Deleted for a board the server deleted", async () => {
	await page.locator('.acts [data-act="history"]').click();
	const row = page.locator(".h-row").filter({ hasText: "Acme pricing" });
	assert.equal((await row.locator(".h-state").textContent()).trim(), "Deleted");
	assert.equal(await row.locator(".track").count(), 0);
	assert.doesNotMatch(await row.textContent(), /Kept until|In progress/);
});

test("no page errors", () => assert.deepEqual(errors, []));
