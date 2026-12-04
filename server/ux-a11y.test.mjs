// Accessibility of the board page: sheets behave as modal dialogs, decisions are said in words,
// small link buttons have a 24px target and faint text keeps 4.5:1. Needs Playwright.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { renderBoard } from "./render.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = await mkdtemp(path.join(tmpdir(), "ux-a11y-"));
const file = path.join(dir, "index.html");
const text = (id, element, severity) => ({ id, group: "copy", kind: "text", page: "Copy", element, severity, problem: "p", change: "c", before: "old words", after: "new words" });
await writeFile(file, renderBoard(await readFile(path.join(here, "board.template.html"), "utf8"), {
	title: "A11y", lead: "", groups: { copy: "Copy" },
	items: [text("t-alpha", "Alpha", "high"), text("t-beta", "Beta", "low")],
}));

// In-memory stand-in for the viewer's db: a decision on Alpha and one comment of mine.
const fake = () => {
	const db = { decisions: { "t-alpha": { status: "yes", by: "me", at: 1 } }, comments: { c1: { item: "t-alpha", text: "hi", by: "me", at: 2 } }, state: {} };
	const ls = {};
	const emit = (n) => (ls[n] ?? []).forEach((f) => f({ docs: Object.entries(db[n]).map(([id, d]) => ({ id, data: () => d })), metadata: { fromCache: false } }));
	const coll = (n) => ({
		orderBy: () => coll(n),
		doc: (id) => ({ set: async (d) => { db[n][id] = d; emit(n); }, delete: async () => { delete db[n][id]; emit(n); } }),
		add: async (d) => { db[n]["c" + Date.now()] = d; emit(n); },
		onSnapshot: (f) => { (ls[n] ??= []).push(f); setTimeout(() => emit(n), 0); return () => {}; },
	});
	const user = { id: async () => "me", can: async () => true, canEdit: async () => true, me: async () => ({ id: "me", color: "" }), profiles: async () => ({}) };
	window.claude = { use: async (n) => (n === "db" ? { collection: coll } : user) };
	localStorage.setItem("rb:boards", JSON.stringify({ "https://x/b/old": { title: "Old", items: 1, yes: 0, no: 0, discuss: 0, done: null, seen: 1, expires: null } }));
};

const browser = await chromium.launch();
const open = async (opts) => {
	const p = await browser.newPage(opts);
	await p.addInitScript(fake);
	await p.goto(`file://${file}`);
	await p.locator(".dec button").first().waitFor({ state: "attached" });
	await p.waitForTimeout(100);
	return p;
};
const focused = (p) => p.evaluate(() => {
	const a = document.activeElement;
	return { text: a?.textContent.trim(), inIndex: !!a?.closest("#index"), inHistory: !!a?.closest("#history") };
});
const luminance = (hex) => {
	const c = hex.match(/\w\w/g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const tokens = (p, names) => p.evaluate((ns) => Object.fromEntries(ns.map((n) => [n, getComputedStyle(document.documentElement).getPropertyValue(`--${n}`).trim()])), names);

try {
	// The decision a glyph shows by colour is in the accessible name too, and follows a new vote.
	const p = await open({ viewport: { width: 1280, height: 900 } });
	assert.equal(await p.getByRole("link", { name: "Alpha — Apply, High", exact: true }).count(), 1, "index link says the decision");
	assert.equal(await p.getByRole("link", { name: "Beta — open, Low", exact: true }).count(), 1, "an undecided card is said to be open");
	assert.equal(await p.getByRole("heading", { name: "Alpha — Apply", exact: true }).count(), 1, "card heading says the decision");
	await p.locator('#t-beta .dec button[data-v="no"]').click();
	await p.waitForTimeout(200);
	assert.equal(await p.getByRole("heading", { name: "Beta — Skip", exact: true }).count(), 1, "the name follows a vote");
	await p.evaluate(() => scrollTo(0, document.getElementById("t-alpha").getBoundingClientRect().top + scrollY - 80));
	await p.waitForTimeout(200);
	assert.match(await p.locator("#pos-name").textContent(), /^(Alpha|Beta)$/, "the step bar shows the bare title, not the spoken decision");

	// Link buttons: at least 24px tall.
	const del = await p.locator("[data-del]").first().boundingBox();
	assert.ok(del.height >= 24, `Delete is ${del.height}px tall`);

	// Past reviews returns focus to the button that opened it.
	await p.locator('.acts [data-act="history"]').focus();
	await p.keyboard.press("Enter");
	assert.ok((await focused(p)).inHistory, "focus moves into Past reviews");
	const forget = await p.locator("[data-forget]").first().boundingBox();
	assert.ok(forget.height >= 24, `Forget is ${forget.height}px tall`);
	await p.keyboard.press("Escape");
	assert.equal((await focused(p)).text, "Past reviews", "focus returns to its trigger");

	// Faint text: 4.5:1 on the light page and header.
	const light = await tokens(p, ["faint", "bg", "head"]);
	for (const bg of ["bg", "head"]) assert.ok(contrast(light.faint, light[bg]) >= 4.5, `light --faint on --${bg}: ${contrast(light.faint, light[bg]).toFixed(2)}`);
	await p.close();

	const dark = await open({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
	const d = await tokens(dark, ["faint", "bg", "head", "sel"]);
	for (const bg of ["bg", "head", "sel"]) assert.ok(contrast(d.faint, d[bg]) >= 4.5, `dark --faint on --${bg}: ${contrast(d.faint, d[bg]).toFixed(2)}`);
	await dark.close();

	// Phone: the Cards sheet is a modal dialog with its own Close.
	const m = await open({ viewport: { width: 390, height: 844 } });
	await m.locator('[data-act="index"]').click();
	await m.waitForTimeout(300);
	assert.deepEqual(await focused(m), { text: "Close", inIndex: true, inHistory: false }, "focus moves to the sheet's Close");
	assert.equal(await m.getByRole("dialog", { name: "Cards" }).count(), 1, "the sheet is a named dialog");
	assert.deepEqual(await m.evaluate(() => [".bar", "main", ".stepper"].map((s) => document.querySelector(s).inert)), [true, true, true], "the page behind is inert");
	for (let i = 0; i < 15; i++) await m.keyboard.press("Tab");
	assert.ok((await focused(m)).inIndex, "Tab stays inside the sheet");
	await m.keyboard.press("Escape");
	assert.equal((await focused(m)).text.startsWith("Cards"), true, "Esc returns focus to the Cards button");
	assert.equal(await m.evaluate(() => document.querySelector("main").inert), false, "the page is live again");
	await m.locator('[data-act="index"]').click();
	await m.waitForTimeout(300);
	await m.locator("#index [data-close]").click();
	assert.equal((await focused(m)).text.startsWith("Cards"), true, "Close returns focus to the Cards button");
	// Past reviews opened from the sheet comes back to the Cards button, not to a button in a closed sheet.
	await m.locator('[data-act="index"]').click();
	await m.waitForTimeout(300);
	await m.locator('.index-tools [data-act="history"]').click();
	assert.ok((await focused(m)).inHistory, "Past reviews takes focus");
	await m.locator("#history [data-close]").click();
	assert.equal((await focused(m)).text.startsWith("Cards"), true, "focus lands on the Cards button");
	await m.close();
} finally {
	await browser.close();
}
console.log("ux-a11y ok");
