// Contract as the agent and the owner see it: commands in (cli.mjs), the board published to the
// Worker (worker/, run locally by wrangler) and opened in a browser, decisions back.
// Run: docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { unstable_startWorker } from "wrangler";
import { run } from "./cli.mjs";

const TOKEN = "test-token";
let root, worker, url, browser;
const cli = async (...args) => {
	const r = await run(args, { root, url, token: TOKEN });
	return { ...r.out, code: r.code };
};

// Two 2x PNGs of the given CSS sizes, written into the group folder.
async function shots(dir, id, [bw, bh], [aw, ah]) {
	const page = await browser.newPage({ deviceScaleFactor: 2 });
	for (const [side, w, h, color] of [["before", bw, bh, "#c33"], ["after", aw, ah, "#3c3"]]) {
		await page.setViewportSize({ width: w, height: h });
		await page.setContent(`<body style="margin:0;background:${color}"></body>`);
		await page.screenshot({ path: path.join(dir, side, `${id}.png`) });
	}
	await page.close();
}
const item = (id, extra = {}) => ({ id, element: id, problem: "p", change: "c", before: `before/${id}.png`, after: `after/${id}.png`, ...extra });
const ui = JSON.stringify({ ui: "UI" });

before(async () => {
	root = await mkdtemp(path.join(tmpdir(), "rb-"));
	browser = await chromium.launch();
	worker = await unstable_startWorker({
		config: new URL("../worker/wrangler.jsonc", import.meta.url).pathname,
		bindings: { API_TOKEN: { type: "plain_text", value: TOKEN } },
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});
	url = (await worker.url).origin;
});
after(async () => {
	await worker?.dispose();
	await browser?.close();
});

test("init scaffolds groups and refuses an existing board or a dir outside the root", async () => {
	const dir = path.join(root, "p1", "design", "review");
	const r = await cli("init", dir, "Доска", JSON.stringify({ ui: "Интерфейс" }));
	assert.equal(r.code, 0);
	assert.deepEqual(JSON.parse(await readFile(path.join(dir, "board.json"), "utf8")).groups, { ui: "Интерфейс" });
	assert.ok(existsSync(path.join(dir, "ui", "before")) && existsSync(path.join(dir, "shot.mjs")));
	assert.equal((await cli("init", dir, "Again", ui)).code, 1);
	const outside = await cli("init", "/etc/review", "T", ui);
	assert.equal(outside.code, 1);
	assert.match(outside.error, /under/);
});

test("build refuses render-breaking items, warns on the rest, and publishes the board at a stable link", async () => {
	const dir = path.join(root, "p2");
	await cli("init", dir, "T", ui);
	await shots(path.join(dir, "ui"), "ui-ok", [300, 100], [300, 100]);
	await shots(path.join(dir, "ui"), "ui-skew", [300, 100], [320, 100]);
	await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([item("ui-ok", { problem: undefined }), item("ui-skew")]));

	const bad = await cli("build", dir);
	assert.equal(bad.code, 1);
	assert.equal(bad.url, undefined, "no link while the board is broken");
	assert.match(bad.errors.join("\n"), /ui-skew: before is 600px wide, after 640px/);
	assert.match(bad.warnings.join("\n"), /ui-ok: no problem/);

	await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([item("ui-ok", { scale: 1 })]));
	const ok = await cli("build", dir);
	assert.equal(ok.code, 0);
	assert.equal(ok.items, 1);
	assert.match(ok.warnings.join("\n"), /ui-ok: scale 1/);
	assert.match(ok.url, new RegExp(`^${url}/b/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/$`), "served by the Worker under a random UUID");
	assert.ok(Math.abs((Date.parse(ok.expires) - Date.now()) / 864e5 - 90) < 0.01, `kept 90 days, expires ${ok.expires}`);
	const res = await fetch(ok.url);
	assert.equal(res.status, 200);
	assert.match(await res.text(), /^<!doctype html>/i, "served as a standards-mode page");
	assert.equal((await fetch(new URL("img/ui-ok-before.webp", ok.url))).status, 200, "images are published with the page");
	assert.equal((await cli("build", dir)).url, ok.url, "a rebuild keeps the link");
	const other = path.join(root, "p2b");
	await cli("init", other, "T", ui);
	assert.notEqual((await cli("build", other)).url, ok.url, "every review dir gets its own board");
});

test("a board id from before UUIDs is replaced, so the board still publishes", async () => {
	const dir = path.join(root, "p2c");
	await cli("init", dir, "T", ui);
	const file = path.join(dir, "board.json");
	await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), id: "dpklkV5UMDz5UunBZXKAY0Dm" }));
	const r = await cli("build", dir);
	assert.equal(r.code, 0, r.error);
	assert.equal((await fetch(r.url)).status, 200);
	assert.ok(r.url.includes(JSON.parse(await readFile(file, "utf8")).id), "the new id is saved for the next build");
});

test("build and decisions say how to configure the Worker when it is not set", async () => {
	const dir = path.join(root, "p3");
	await cli("init", dir, "T", ui);
	for (const cmd of ["build", "decisions"]) {
		const r = await run([cmd, dir], { root, url: "", token: "" });
		assert.equal(r.code, 1);
		assert.match(r.out.error, /REVIEW_BOARD_URL.*REVIEW_BOARD_TOKEN/);
	}
	const wrong = await run(["build", dir], { root, url, token: "nope" });
	assert.equal(wrong.code, 1);
	assert.match(wrong.out.error, /401/);
});

test("a broken manifest is an error, not a crash", async () => {
	const dir = path.join(root, "p4");
	await cli("init", dir, "T", ui);
	await writeFile(path.join(dir, "ui", "manifest.json"), "[{");
	const r = await cli("build", dir);
	assert.equal(r.code, 1);
	assert.match(r.errors.join("\n"), /ui: manifest\.json is not valid JSON/);
});

test("votes, comments, marks and «Готово» made on the board come back from decisions", async () => {
	const dir = path.join(root, "p5");
	await cli("init", dir, "T", JSON.stringify({ ui: "UI", copy: "Copy" }));
	await shots(path.join(dir, "ui"), "ui-a", [300, 100], [300, 100]);
	await shots(path.join(dir, "ui"), "ui-b", [300, 100], [300, 100]);
	await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([item("ui-a"), item("ui-b")]));
	await writeFile(path.join(dir, "copy", "manifest.json"), JSON.stringify([{ id: "copy-cta", kind: "text", element: "CTA", problem: "p", change: "c", before: "Get started", after: "Start" }]));
	const { url: board } = await cli("build", dir);

	const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(board);
	await page.locator('#ui-a .dec button[data-v="yes"]').click();
	await page.locator('#copy-cta .dec button[data-v="discuss"]').click();
	await page.locator("#copy-cta .c-form textarea").fill("Короче");
	await page.locator("#copy-cta .c-form .btn").click();
	// A point mark on «После» of ui-a, saved with its comment.
	const art = page.locator("#ui-a");
	await art.locator(".draw-btn").click();
	const b = await art.locator('.shot[data-side="after"] .ink').boundingBox();
	await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
	await art.locator(".mark-form textarea").fill("Тут");
	await art.locator(".mark-form .btn").click();
	await page.locator("#done").click();
	await page.waitForTimeout(300);
	assert.deepEqual(errors, []);

	// Stored by the Worker: a reload shows the same vote.
	await page.reload();
	await page.waitForTimeout(300);
	assert.equal(await page.locator('#ui-a .dec button[data-v="yes"]').getAttribute("aria-pressed"), "true");
	await page.close();

	const d = await cli("decisions", dir);
	assert.equal(d.code, 0);
	assert.equal(d.done, true);
	assert.deepEqual(d.tally, { yes: 1, no: 0, discuss: 1, none: 1 });
	assert.deepEqual(d.none.map((i) => i.id), ["ui-b"]);
	assert.deepEqual(d.discuss[0].comments.map((c) => c.text), ["Короче"]);
	const [mark] = d.yes[0].comments;
	assert.equal(mark.text, "Тут");
	assert.deepEqual(mark.marks.map((m) => [m.n, m.side]), [[1, "after"]]);
	assert.ok(existsSync(mark.marks[0].png), "the mark is drawn onto the screenshot");
});

test("the cli prints one JSON result and fails the process on errors", async () => {
	const out = [];
	const dir = path.join(root, "p6");
	await cli("init", dir, "T", ui);
	const child = spawn(process.execPath, [new URL("./cli.mjs", import.meta.url).pathname, "decisions", dir], { env: { ...process.env, REVIEW_BOARD_ROOT: root, REVIEW_BOARD_URL: url, REVIEW_BOARD_TOKEN: TOKEN } });
	child.stdout.on("data", (c) => out.push(c));
	const code = await new Promise((r) => child.once("exit", r));
	assert.equal(code, 1);
	assert.match(JSON.parse(Buffer.concat(out).toString()).error, /not built yet/);
});
