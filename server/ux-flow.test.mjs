// The review flow on a served board: Discuss asks for the reason, Finish checks for open cards,
// Mark works on one shot at full width, and the local file says once where voting works.
// Needs Playwright. Run with the other tests: node --test "server/*.test.mjs"
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, after } from "node:test";
import { chromium } from "playwright";
import { buildBoard } from "./board.mjs";

const dir = await mkdtemp(path.join(tmpdir(), "ux-flow-"));
const browser = await chromium.launch();
after(() => browser.close());

await mkdir(path.join(dir, "ui", "shots"), { recursive: true });
for (const [name, color] of [["a-before", "#c33"], ["a-after", "#3c3"], ["b-before", "#33c"], ["b-after", "#cc3"]]) {
	const p = await browser.newPage({ viewport: { width: 600, height: 300 }, deviceScaleFactor: 2 });
	await p.setContent(`<body style="margin:0;background:${color}"></body>`);
	await p.screenshot({ path: path.join(dir, "ui", "shots", `${name}.png`) });
	await p.close();
}
await writeFile(path.join(dir, "board.json"), JSON.stringify({ title: "Flow", lead: "Lead", scale: 2, groups: { ui: "Interface" } }));
const shot = (id) => ({ id: `ui-${id}`, page: "Home", route: "/", element: `Card ${id}`, problem: "p", change: "c", before: `shots/${id}-before.png`, after: `shots/${id}-after.png` });
await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([shot("a"), shot("b")]));
assert.deepEqual((await buildBoard(dir)).errors, []);
const url = `file://${path.join(dir, "out", "index.html")}`;

// The viewer's db, in memory, exposed as window.__store so a test can read what was written.
const fakeViewer = () => {
	const store = { decisions: new Map(), comments: new Map(), state: new Map() };
	const listeners = { decisions: [], comments: [], state: [] };
	window.__store = store;
	let seq = 0;
	const snap = (name) => ({ docs: [...store[name]].map(([id, d]) => ({ id, data: () => d })), metadata: { fromCache: false } });
	const emit = (name) => queueMicrotask(() => listeners[name].forEach((f) => f(snap(name))));
	const coll = (name) => ({
		orderBy: () => coll(name),
		doc: (id) => ({ set: async (d) => { store[name].set(id, structuredClone(d)); emit(name); }, delete: async () => { store[name].delete(id); emit(name); } }),
		add: async (d) => { const id = `c${++seq}`; store[name].set(id, structuredClone(d)); emit(name); return { id }; },
		onSnapshot: (next) => { listeners[name].push(next); queueMicrotask(() => next(snap(name))); return () => {}; },
	});
	const user = { id: async () => "u_me", can: async () => true, canEdit: async () => false, me: async () => ({ id: "u_me", color: "" }), profiles: async () => ({}) };
	window.claude = { use: async (n) => (n === "db" ? { collection: coll } : n === "user" ? user : null) };
};
async function open() {
	const page = await browser.newPage({ viewport: { width: 1280, height: 700 } });
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.addInitScript(fakeViewer);
	await page.goto(url);
	await page.locator(".dec button").first().waitFor();
	return { page, errors };
}
const decided = (page) => page.evaluate(() => Object.fromEntries([...window.__store.decisions].map(([id, d]) => [id, d.status])));
const topOf = (page, id) => page.locator(`#${id}`).evaluate((a) => Math.round(a.getBoundingClientRect().top));
const showCard = async (page, id) => {
	await page.locator(`#${id}`).evaluate((a) => a.scrollIntoView({ block: "start" }));
	await page.waitForTimeout(300);
};

test("Discuss keeps the card and asks for the reason; Apply moves on", async () => {
	const { page, errors } = await open();
	await showCard(page, "ui-a");
	await page.locator('#ui-a .dec button[data-v="discuss"]').click();
	await page.waitForTimeout(600);
	assert.equal((await decided(page))["ui-a"], "discuss");
	const box = page.locator("#ui-a .c-form textarea");
	assert.ok(await box.evaluate((t) => t === document.activeElement), "the comment box takes focus");
	assert.equal(await box.getAttribute("placeholder"), "What should we discuss?");
	assert.ok(await page.locator("#ui-a .c-form").isVisible(), "the card stays on screen");
	await showCard(page, "ui-a");
	await page.locator('#ui-a .dec button[data-v="yes"]').click();
	await page.waitForTimeout(600);
	assert.ok((await topOf(page, "ui-b")) < 100, "Apply moves on to the next card");
	assert.deepEqual(errors, []);
	await page.close();
});

test("Finish with open cards lists them first; Finish anyway or none open finishes", async () => {
	const { page, errors } = await open();
	const done = () => page.evaluate(() => window.__store.state.has("done"));
	const pop = page.locator("#finish-pop");
	await page.locator("#done").click();
	assert.ok(await pop.isVisible(), "a check opens under the button");
	assert.match(await pop.textContent(), /2 cards are still open[\s\S]*Card a[\s\S]*Card b/);
	assert.equal(await done(), false, "nothing is finished yet");
	await pop.locator('[data-fp="finish"]').click();
	await page.waitForTimeout(200);
	assert.equal(await done(), true, "Finish anyway finishes");
	assert.ok(await pop.isHidden());
	await page.locator("#done").click();
	await page.waitForTimeout(200);
	assert.equal(await done(), false, "Finished reopens the review, no check");
	await page.evaluate(async () => {
		const db = await window.claude.use("db");
		for (const id of ["ui-a", "ui-b"]) await db.collection("decisions").doc(id).set({ status: "yes", by: "u_me", at: 1 });
	});
	await page.waitForTimeout(200);
	await page.locator("#done").click();
	await page.waitForTimeout(200);
	assert.equal(await done(), true, "with no open card Finish finishes at once");
	assert.ok(await pop.isHidden());
	assert.deepEqual(errors, []);
	await page.close();
});

test("Mark from the slider draws on After at full width, the form below the shot", async () => {
	const { page, errors } = await open();
	const art = page.locator("#ui-b");
	await showCard(page, "ui-b");
	assert.equal(await art.locator(".stage").getAttribute("data-mode"), "split");
	await art.locator(".draw-btn").click();
	assert.equal(await art.locator(".stage").getAttribute("data-mode"), "after", "the slider switches to After");
	assert.ok(await art.locator('.shot[data-side="before"]').isHidden(), "Before is not shown beside it");
	const ink = art.locator('.shot[data-side="after"] .ink');
	await ink.scrollIntoViewIfNeeded();
	const b = await ink.boundingBox();
	assert.ok(b.width >= 590, `After is shown at its full 600px width, got ${b.width}`);
	await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.3);
	await page.mouse.down();
	for (let i = 1; i <= 8; i++) await page.mouse.move(b.x + b.width * (0.2 + i * 0.03), b.y + b.height * 0.3);
	await page.mouse.up();
	const form = art.locator(".mark-form");
	assert.ok(await form.isVisible());
	assert.ok((await form.boundingBox()).y >= b.y + b.height, "the form sits below the shot, not on it");
	await form.locator("textarea").fill("Here");
	await form.locator(".btn").click();
	await page.waitForTimeout(200);
	const saved = await page.evaluate(() => [...window.__store.comments.values()]);
	assert.equal(saved.length, 1);
	assert.equal(saved[0].marks[0].side, "after");
	assert.ok(saved[0].marks[0].pts.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1), "0-1 image coordinates");
	assert.ok(Math.abs(saved[0].marks[0].pts[0][0] - 0.2) < 0.02, "the stroke starts where the pointer went down");
	assert.deepEqual(errors, []);
	await page.close();
});

test("the local file says once where voting works and offers no decision keys", async () => {
	const page = await browser.newPage({ viewport: { width: 1280, height: 700 } });
	await page.goto(url);
	await page.waitForTimeout(300);
	assert.ok(await page.locator("#local-note").isVisible(), "one notice under the intro");
	assert.match(await page.locator("#local-note").textContent(), /agent's link/);
	assert.equal(await page.locator(".dec-slot", { hasText: "agent's link" }).count(), 0, "no card repeats it");
	assert.doesNotMatch(await page.locator(".keys").innerText(), /decide/, "the key hint offers only stepping");
	await page.close();
});
