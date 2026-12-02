// Board builder, template and mark drawing. Needs Playwright.
// Run with the other tests: node --test "server/*.test.mjs"
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { buildBoard, getDecisions, initBoard } from "./board.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = await mkdtemp(path.join(tmpdir(), "board-"));
const browser = await chromium.launch();
const page = await browser.newPage();

// 2x fixtures: "grow" changes height (opens side by side), "same" keeps it (opens as slider),
// "skew" has a different width (must be refused).
await mkdir(path.join(dir, "ui", "shots"), { recursive: true });
for (const [name, color, w, h] of [
	["grow-before", "#c33", 500, 120], ["grow-after", "#3c3", 500, 160],
	["same-before", "#33c", 300, 100], ["same-after", "#cc3", 300, 100],
	["skew-before", "#333", 300, 100], ["skew-after", "#999", 320, 100],
]) {
	const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
	await p.setContent(`<body style="margin:0;background:${color}"></body>`);
	await p.screenshot({ path: path.join(dir, "ui", "shots", `${name}.png`) });
	await p.close();
}
await writeFile(path.join(dir, "board.json"), JSON.stringify({ title: "Self </script> $& /*BOARD*/{} test", lead: "Lead", scale: 2, groups: { ui: "Interface", copy: "Copy" } }));
const shot = (id, extra = {}) => ({ id: `ui-${id}`, page: "Home", route: "/", element: id, problem: "p", change: "c", before: `shots/${id}-before.png`, after: `shots/${id}-after.png`, ...extra });
await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([
	shot("grow", { severity: "high", viewport: "desktop", proto: "proto/ui-grow.html" }),
	shot("same"),
	shot("skew"),
]));
await mkdir(path.join(dir, "copy"));
await writeFile(path.join(dir, "copy", "manifest.json"), JSON.stringify([
	{ id: "copy-cta", kind: "text", element: "CTA label", problem: "p", change: "c", before: "Get started for free today", after: "Start free today" },
	{ id: "copy-bad", kind: "text", element: "Broken", problem: "p", change: "c", before: "x" },
]));

// Broken items are reported as errors, while the rest still builds into the page.
const built = await buildBoard(dir);
assert.match(built.errors.join("\n"), /copy-bad: text item needs before\/after strings/);
assert.match(built.errors.join("\n"), /ui-skew: before is 600px wide, after 640px/);
assert.match(built.warnings.join("\n"), /ui-grow: heights 240\/320, opens side by side/);
assert.equal(built.items, 3);
assert.deepEqual((await readdir(path.join(dir, "out", "img"))).filter((f) => f.startsWith("ui-grow")).sort(), ["ui-grow-after.webp", "ui-grow-before.webp"], "images re-encoded to WebP");
// out/board.json is what gets uploaded: the page's data, with paths relative to the review dir,
// so nothing about the machine (home dir, user name) leaves it.
const uploaded = await readFile(path.join(dir, "out", "board.json"), "utf8");
assert.deepEqual(JSON.parse(uploaded).items.map((i) => i.id), ["ui-grow", "ui-same", "copy-cta"]);
assert.equal(JSON.parse(uploaded).items[0].proto, "ui/proto/ui-grow.html");
assert.ok(!uploaded.includes(dir), "no local path is uploaded");

// shot.mjs: a page served over HTTP under a non-loopback name (like host.docker.internal)
// is shot at 2x; third-party requests stay blocked.
const { createServer } = await import("node:http");
const server = createServer((req, res) => {
	res.setHeader("content-type", "text/html");
	res.end('<body style="margin:0"><div id="box" style="width:120px;height:40px;background:#c33"></div><img src="https://example.com/x.png"></body>');
}).listen(0, "0.0.0.0");
await new Promise((r) => server.once("listening", r));
const shotOut = path.join(dir, "shot.png");
const hostName = (await import("node:os")).hostname();
// Async: a sync child would block this process and its server could never answer.
const { execFile } = await import("node:child_process");
const shotLog = await new Promise((ok, fail) => execFile(process.execPath, [path.join(here, "shot.mjs"), `http://${hostName}:${server.address().port}/`, shotOut, "300", "200", "#box"], (e, out) => (e ? fail(e) : ok(out))));
server.close();
assert.match(shotLog, /saved/);
const shotBuf = await readFile(shotOut);
assert.deepEqual([shotBuf.readUInt32BE(16), shotBuf.readUInt32BE(20)], [240, 80], "element shot at deviceScaleFactor 2");

// initBoard scaffolds a new board that builds empty, and never overwrites one.
const fresh = path.join(dir, "fresh");
await initBoard(fresh, "Новая доска", { ui: "Интерфейс", copy: "Тексты" });
assert.equal(JSON.parse(await readFile(path.join(fresh, "board.json"), "utf8")).scale, 2);
assert.deepEqual((await readdir(path.join(fresh, "ui"))).sort(), ["after", "before", "capture.sh", "manifest.json", "proto"]);
await assert.rejects(initBoard(path.join(dir, "bad"), "T", { "Bad Key": "x" }), /group keys/, "group keys are checked");
assert.deepEqual(await buildBoard(fresh), { items: 0, errors: [], warnings: [] });

const html = await readFile(path.join(dir, "out", "index.html"), "utf8");
assert.ok(html.includes("<title>Self &lt;/script&gt; $&amp; /*BOARD*/{} test</title>"), "title is escaped text; neither $& nor a placeholder in it expands");

const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.setViewportSize({ width: 1280, height: 900 });
await page.goto(`file://${path.join(dir, "out", "index.html")}`);
await page.waitForTimeout(300);
const state = await page.evaluate(() => {
	const img = document.querySelector("#ui-grow .sbs img");
	return {
		title: document.getElementById("title").textContent,
		sections: [...document.querySelectorAll(".page-head h2")].map((h) => h.textContent),
		ratio: document.querySelector("#ui-grow .compare").style.aspectRatio,
		cssWidth: document.querySelector("#ui-grow .compare").style.maxWidth,
		growMode: document.querySelector("#ui-grow .stage").dataset.mode,
		growPressed: document.querySelector("#ui-grow .seg [aria-pressed=true]").dataset.m,
		sameMode: document.querySelector("#ui-same .stage").dataset.mode,
		sbsShown: getComputedStyle(document.querySelector("#ui-grow .sbs")).display !== "none",
		sliderHidden: getComputedStyle(document.querySelector("#ui-grow .compare")).display === "none",
		natural: img.naturalWidth,
		figTops: [...document.querySelectorAll("#ui-grow .sbs figure")].map((f) => Math.round(f.getBoundingClientRect().top)),
		imgTops: [...document.querySelectorAll("#ui-grow .sbs img")].map((i) => Math.round(i.getBoundingClientRect().top)),
		del: [...document.querySelectorAll(".textcmp del")].map((d) => d.textContent),
		ins: [...document.querySelectorAll(".textcmp ins")].map((d) => d.textContent),
		textSeg: document.querySelector("#copy-cta .seg"),
		off: document.querySelector("#ui-grow .off")?.textContent,
	};
});
assert.deepEqual(errors, []);
assert.equal(state.title, "Self </script> $& /*BOARD*/{} test");
assert.deepEqual(state.sections, ["Home", "Copy"], "sections by page, falling back to the group label");
assert.equal(state.ratio, "1000 / 320", "slider sized to the taller image");
assert.equal(state.cssWidth, "500px", "2x shots are shown at their CSS width");
assert.equal(state.natural, 1000, "full resolution kept");
assert.deepEqual([state.growMode, state.growPressed, state.sbsShown, state.sliderHidden], ["side", "side", true, true], "different heights open side by side");
assert.equal(state.sameMode, "split", "equal heights open with the slider");
assert.equal(new Set(state.figTops).size, 1, "side by side means two columns when they fit");
assert.equal(new Set(state.imgTops).size, 1, "both shots start on the same line");
assert.deepEqual(state.del, ["Get", "started", "for"]);
assert.deepEqual(state.ins, ["Start"]);
assert.equal(state.textSeg, null, "text items have no slider controls");
assert.match(state.off, /at the agent's link/, "opened as a local file, the page explains where voting works");

// Stepping through proposals: buttons and J/K scroll to the next or previous card.
const topOf = (id) => page.locator(`#${id}`).evaluate((a) => Math.round(a.getBoundingClientRect().top));
const pos = () => page.locator("#pos").textContent();
// A real pointer click: Playwright's locator.click() first "scrolls" a position:fixed target
// into view, which jumps the page to its end.
const next = async () => {
	const b = await page.locator('.stepper [data-step="1"]').boundingBox();
	await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
};
await page.setViewportSize({ width: 1280, height: 500 });
await page.evaluate(() => scrollTo(0, 0));
await page.waitForTimeout(200);
assert.equal(await pos(), "0 / 3", "above the first card nothing is current");
await next();
await page.waitForTimeout(600);
assert.ok(Math.abs(await topOf("ui-grow")) < 40, "Next goes to the first card");
assert.equal(await pos(), "1 / 3");
await next();
await page.waitForTimeout(600);
assert.ok(Math.abs(await topOf("ui-same")) < 40, "Next goes to the second card");
assert.equal(await pos(), "2 / 3");
await page.keyboard.press("k");
await page.waitForTimeout(600);
assert.ok(Math.abs(await topOf("ui-grow")) < 40, "K goes back");
await page.keyboard.press("j");
await page.waitForTimeout(600);
assert.ok(Math.abs(await topOf("ui-same")) < 40, "J goes forward");
// Phone width: two-column blocks collapse to one.
await page.setViewportSize({ width: 390, height: 844 });
assert.deepEqual(await page.evaluate(() => [".notes", ".review"].map((s) => getComputedStyle(document.querySelector(s)).gridTemplateColumns.split(" ").length)), [1, 1], "one column on a phone");
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, "no sideways scroll on a phone");
await page.setViewportSize({ width: 1280, height: 900 });

await page.locator('#ui-grow .seg button[data-m="split"]').click();
assert.equal(await page.locator("#ui-grow .stage").getAttribute("data-mode"), "split");
assert.equal(await page.locator("#ui-grow .compare").evaluate((e) => getComputedStyle(e).display), "block", "slider comes back");
await page.locator('#ui-grow .seg button[data-m="after"]').click();
assert.equal(await page.locator("#ui-grow .compare").getAttribute("data-mode"), "after");
await page.locator('.chip[data-f="high"]').click();
assert.deepEqual(await page.locator("article.item").evaluateAll((a) => a.map((x) => x.id)), ["ui-grow"]);

// Inside the viewer: a fake window.claude with an in-memory db, so votes, comments and marks
// run end to end.
const viewer = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const viewerErrors = [];
viewer.on("pageerror", (e) => viewerErrors.push(e.message));
await viewer.addInitScript(() => {
	const store = { decisions: new Map(), comments: new Map(), state: new Map() };
	const listeners = { decisions: [], comments: [], state: [] };
	window.__store = store;
	// Written by an older board: one `mark` instead of `marks`.
	store.comments.set("legacy", { item: "ui-grow", text: "old", by: "u_other", at: 1, mark: { side: "after", pts: [[0.5, 0.5]] } });
	// From the short-lived version that put several strokes in one comment.
	store.comments.set("multi", { item: "ui-grow", text: "two", by: "u_other", at: 2, marks: [{ side: "before", pts: [[0.2, 0.2]] }, { side: "after", pts: [[0.8, 0.8]] }] });
	let seq = 0;
	const snap = (name) => ({ docs: [...store[name]].sort((a, b) => (a[1].at ?? 0) - (b[1].at ?? 0)).map(([id, d]) => ({ id, data: () => d })), metadata: { fromCache: false } });
	const emit = (name) => queueMicrotask(() => listeners[name].forEach((f) => f(snap(name))));
	const coll = (name) => ({
		orderBy: () => coll(name),
		doc: (id = `c${++seq}`) => ({
			set: async (d) => { store[name].set(id, structuredClone(d)); emit(name); },
			delete: async () => { store[name].delete(id); emit(name); },
		}),
		add: async (d) => { const id = `c${++seq}`; store[name].set(id, structuredClone(d)); emit(name); return { id }; },
		onSnapshot: (next) => { listeners[name].push(next); queueMicrotask(() => next(snap(name))); return () => {}; },
	});
	const db = { collection: coll };
	const user = {
		id: async () => "u_me", can: async () => true, canEdit: async () => false,
		me: async () => ({ id: "u_me", color: "rgb(200, 30, 90)" }),
		profiles: async (ids) => Object.fromEntries([].concat(ids).map((id) => [id, { id, name: "Tester", avatarUrl: "", color: "rgb(200, 30, 90)" }])),
	};
	window.claude = { use: async (n) => (n === "db" ? db : n === "user" ? user : null) };
});
await viewer.goto(`file://${path.join(dir, "out", "index.html")}`);
await viewer.waitForTimeout(400);
const art = viewer.locator("#ui-same");
assert.ok(await art.locator(".draw-btn").isVisible(), "writers see the mark button");
await art.locator(".draw-btn").click();
assert.equal(await art.locator(".stage").getAttribute("data-mode"), "side", "drawing switches to side by side");

// Every stroke is its own numbered mark and opens a comment form at once; saving needs text.
const stroke = async (side, x0, y0, dx, dy) => {
	await art.locator(".stage").scrollIntoViewIfNeeded();
	const b = await art.locator(`.shot[data-side="${side}"] .ink`).boundingBox();
	await viewer.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
	await viewer.mouse.down();
	for (let i = 1; i <= 10; i++) await viewer.mouse.move(b.x + b.width * (x0 + i * dx), b.y + b.height * (y0 + i * dy));
	await viewer.mouse.up();
};
const markForm = art.locator(".mark-form");
const comments = () => viewer.evaluate(() => [...window.__store.comments.values()].filter((c) => c.item === "ui-same"));
const save = async (text) => {
	await markForm.locator("textarea").fill(text);
	await markForm.locator(".btn").click();
	await viewer.waitForTimeout(200);
};

await stroke("after", 0.1, 0.2, 0.05, 0.05);
assert.ok(await markForm.isVisible(), "a comment form opens right after drawing");
assert.match(await markForm.locator("label").textContent(), /Mark 1/);
if (process.env.LOOK) await art.locator(".stage").screenshot({ path: process.env.LOOK });
assert.ok(await markForm.locator("textarea").evaluate((t) => t === document.activeElement), "the form takes focus");
assert.ok(await markForm.locator(".btn").isDisabled(), "a mark cannot be saved without a comment");
await markForm.locator("textarea").fill("   ");
assert.ok(await markForm.locator(".btn").isDisabled(), "blank text does not count");
await save("Подсказка в одну строку");
assert.ok(await markForm.isHidden(), "the form closes after saving");

await stroke("before", 0.2, 0.7, 0.04, -0.02);
assert.match(await markForm.locator("label").textContent(), /Mark 2/, "each mark gets the next number");
await save("Роль выровнять по полю");

// A cancelled stroke leaves nothing behind.
await stroke("after", 0.6, 0.1, 0.02, 0.03);
await markForm.locator("[data-cancel]").click();
assert.ok(await markForm.isHidden());
assert.equal(await art.locator(".ink path.pending").count(), 0, "cancel removes the drawn stroke");

// A click is a point mark.
await art.locator(".stage").scrollIntoViewIfNeeded();
const bb = await art.locator('.shot[data-side="before"] .ink').boundingBox();
await viewer.mouse.click(bb.x + bb.width * 0.5, bb.y + bb.height * 0.5);
assert.match(await markForm.locator("label").textContent(), /Mark 3/);
await save("Точка");

const saved = await comments();
assert.deepEqual(saved.map((c) => [c.text, c.marks.length, c.marks[0].side]), [["Подсказка в одну строку", 1, "after"], ["Роль выровнять по полю", 1, "before"], ["Точка", 1, "before"]], "one mark per comment, text required");
assert.ok(saved[0].marks[0].pts.length > 5 && saved[0].marks[0].pts.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1), "stroke stored in 0-1 image coordinates");
assert.ok(Math.abs(saved[0].marks[0].pts[0][0] - 0.1) < 0.02 && Math.abs(saved[0].marks[0].pts[0][1] - 0.2) < 0.02, "stroke starts where the pointer went down");
assert.equal(saved[2].marks[0].pts.length, 1, "a click is stored as a single point");
assert.equal(await art.getAttribute("data-draw"), "1", "drawing stays on after a mark is saved");

const drawn = await art.evaluate((a) => ({
	afterPaths: a.querySelectorAll('.shot[data-side="after"] .ink path').length,
	beforePaths: a.querySelectorAll('.shot[data-side="before"] .ink path').length,
	pins: [...a.querySelectorAll(".pin")].map((p) => [p.closest(".shot").dataset.side, p.textContent]),
	nums: [...a.querySelectorAll(".c-num")].map((n) => n.textContent),
	stroke: a.querySelector('.shot[data-side="after"] .ink path').style.stroke,
}));
assert.deepEqual(drawn, { afterPaths: 1, beforePaths: 1, pins: [["before", "2"], ["before", "3"], ["after", "1"]], nums: ["1", "2", "3"], stroke: "rgb(200, 30, 90)" });

// Hovering a comment lights up its own mark only.
await art.locator(".comment").first().hover();
assert.deepEqual(await art.locator(".ink path").evaluateAll((ps) => ps.map((p) => [p.closest(".shot").dataset.side, p.getAttribute("class")])), [["before", ""], ["after", "hot"]]);

// A comment saved by an older board with a single `mark` still shows.
assert.deepEqual(await viewer.locator("#ui-grow .pin").allTextContents(), ["2", "1", "3"], "older comments render, one number per stroke");
assert.deepEqual(await viewer.locator("#ui-grow .c-num").allTextContents(), ["1", "2", "3"]);

// Esc closes an open form first, then stops drawing; deleting a comment renumbers the rest.
await stroke("after", 0.5, 0.5, 0.01, 0.01);
await viewer.keyboard.press("Escape");
assert.ok(await markForm.isHidden(), "Esc cancels the open mark");
assert.equal(await art.getAttribute("data-draw"), "1");
await viewer.keyboard.press("Escape");
assert.equal(await art.getAttribute("data-draw"), null);
await art.locator("[data-del]").first().click();
await art.locator("[data-del]").first().click();
await viewer.waitForTimeout(200);
assert.equal(await art.locator(".ink path").count(), 1, "deleting the comment removes its stroke");
assert.deepEqual(await art.locator(".pin").allTextContents(), ["1", "2"], "remaining marks renumber");
assert.deepEqual(viewerErrors, []);

// getDecisions: the stored marks come back numbered per item and drawn onto the screenshots.
// The pin is a 12px-radius disc with a white digit in the middle; sample its edge, not the digit.
const left = await viewer.evaluate(() => [...window.__store.comments.entries()].filter(([, c]) => c.item === "ui-same"));
const back = await getDecisions(dir, {
	comments: { ...Object.fromEntries(left), plain: { item: "ui-same", text: "Без пометки", at: 1 } },
	decisions: { "ui-same": { status: "yes", by: "owner", at: 1 } },
});
const same = back.yes.find((i) => i.id === "ui-same");
assert.deepEqual(same.comments.map((c) => [c.text, c.marks.map((m) => `${m.n}${m.side}`).join()]), [["Без пометки", ""], ["Роль выровнять по полю", "1before"], ["Точка", "2before"]], "time order, marks numbered per item");
assert.deepEqual((await readdir(path.join(dir, "marks"))).sort(), ["ui-same-before.png"], "only shots that carry marks are drawn");
const red = await viewer.evaluate(async (src) => {
	const i = new Image(); i.src = src; await i.decode();
	const c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight;
	const g = c.getContext("2d"); g.drawImage(i, 0, 0);
	const [r, gg, b] = g.getImageData(Math.round(c.width / 2) + 8, Math.round(c.height / 2), 1, 1).data;
	return [r, gg, b];
}, `data:image/png;base64,${(await readFile(path.join(dir, "marks", "ui-same-before.png"))).toString("base64")}`);
assert.ok(red[0] > 200 && red[1] < 80, `the point mark is drawn where it was placed, got rgb(${red})`);

await browser.close();
console.log("review-board selftest: ok");
