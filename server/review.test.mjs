// Contract as the agent and the owner see it: commands in (cli.mjs), the board published to the
// Worker (worker/, run locally by wrangler) and opened in a browser, decisions back.
// Run: docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { unstable_startWorker } from "wrangler";
import { run } from "./cli.mjs";

const TOKEN = "test-token";
let root, worker, url, browser, gh;
// Stands in for github.com (device flow) and api.github.com (/user). The first poll is still pending,
// as when the user has not entered the code yet.
const LOGINS = { gho_alice: "alice" };
const asked = [];
const github = createServer(async (req, res) => {
	let body = "";
	for await (const c of req) body += c;
	const form = Object.fromEntries(new URLSearchParams(body));
	asked.push({ path: req.url, form });
	const send = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
	if (req.url === "/login/device/code") return send(200, { device_code: "dev-1", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 0 });
	if (req.url === "/login/oauth/access_token") return send(200, asked.filter((a) => a.path === req.url).length < 2 ? { error: "authorization_pending" } : { access_token: "gho_alice", token_type: "bearer", scope: "" });
	const login = req.url === "/user" && LOGINS[req.headers.authorization?.replace(/^Bearer /, "")];
	send(login ? 200 : 401, login ? { login } : { message: "Bad credentials" });
});
const cli = async (...args) => {
	// No token: anyone's plugin publishes to a public server.
	const r = await run(args, { root, url, token: "" });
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
	github.listen(0, "127.0.0.1");
	await new Promise((r) => github.once("listening", r));
	gh = `http://127.0.0.1:${github.address().port}`;
	worker = await unstable_startWorker({
		config: new URL("../worker/wrangler.jsonc", import.meta.url).pathname,
		bindings: { API_TOKEN: { type: "plain_text", value: TOKEN }, GITHUB_API: { type: "plain_text", value: gh } },
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});
	url = (await worker.url).origin;
});
after(async () => {
	await worker?.dispose();
	await browser?.close();
	github.close();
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
	const saved = JSON.parse(await readFile(path.join(dir, "board.json"), "utf8"));
	assert.ok(ok.url.includes(saved.id) && saved.key && !ok.url.includes(saved.key), "the board's key stays in board.json, out of the link");
	assert.equal((await cli("build", dir)).url, ok.url, "a rebuild keeps the link");
	const other = path.join(root, "p2b");
	await cli("init", other, "T", ui);
	assert.notEqual((await cli("build", other)).url, ok.url, "every review dir gets its own board");
});

test("a board.json from before board keys gets a new board, so it still publishes", async () => {
	const dir = path.join(root, "p2c");
	await cli("init", dir, "T", ui);
	const file = path.join(dir, "board.json");
	const old = crypto.randomUUID();
	await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), id: old }));
	const r = await cli("build", dir);
	assert.equal(r.code, 0, r.error);
	assert.equal((await fetch(r.url)).status, 200);
	const saved = JSON.parse(await readFile(file, "utf8"));
	assert.ok(saved.id !== old && saved.key && r.url.includes(saved.id), "the new id and key are saved for the next build");
});

test("a board the server no longer has is published again under a new link", async () => {
	const dir = path.join(root, "p3");
	await cli("init", dir, "T", ui);
	const first = await cli("build", dir);
	const { id } = JSON.parse(await readFile(path.join(dir, "board.json"), "utf8"));
	// Same as expiry: the admin's delete drops the page, the votes and the key.
	await fetch(`${url}/api/admin/boards/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${TOKEN}` } });
	const again = await cli("build", dir);
	assert.equal(again.code, 0, again.error);
	assert.notEqual(again.url, first.url);
	assert.equal((await fetch(again.url)).status, 200);
	assert.equal((await cli("decisions", dir)).code, 0, "decisions read the new board");
});

test("an admin token skips the public limits, and a wrong one is named in the error", async () => {
	const dir = path.join(root, "p3b");
	await cli("init", dir, "T", ui);
	assert.equal((await run(["build", dir], { root, url, token: TOKEN })).code, 0);
	const other = path.join(root, "p3c");
	await cli("init", other, "T", ui);
	const wrong = await run(["build", other], { root, url, token: "nope" });
	assert.equal(wrong.code, 1);
	assert.match(wrong.out.error, /401.*REVIEW_BOARD_TOKEN/);
});

test("an unreachable server is an error that names REVIEW_BOARD_URL", async () => {
	const dir = path.join(root, "p3d");
	await cli("init", dir, "T", ui);
	const r = await run(["build", dir], { root, url: "http://127.0.0.1:9", token: "" });
	assert.equal(r.code, 1);
	assert.match(r.out.error, /REVIEW_BOARD_URL/);
});

test("a broken manifest is an error, not a crash", async () => {
	const dir = path.join(root, "p4");
	await cli("init", dir, "T", ui);
	await writeFile(path.join(dir, "ui", "manifest.json"), "[{");
	const r = await cli("build", dir);
	assert.equal(r.code, 1);
	assert.match(r.errors.join("\n"), /ui: manifest\.json is not valid JSON/);
});

test("votes, comments, marks and Done made on the board come back from decisions", async () => {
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
	// ui-b is still open, so Finish asks first.
	await page.locator("#done").click();
	await page.locator('#finish-pop [data-fp="finish"]').click();
	await page.waitForTimeout(300);
	assert.deepEqual(errors, []);
	// The board has no avatars: an empty <img> would show as a broken image next to each comment.
	assert.equal(await page.locator("#copy-cta .comment img").isVisible(), false, "no broken avatar");
	assert.ok((await page.locator("#copy-cta .comment p").boundingBox()).width > 200, "without an avatar the comment text takes the row");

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

test("login signs in with GitHub's device flow, asking for no scopes, and saves the token", async () => {
	const envFile = path.join(root, "cfg", "env");
	await mkdir(path.dirname(envFile));
	await writeFile(envFile, "REVIEW_BOARD_URL=https://boards.example\nREVIEW_BOARD_GITHUB_TOKEN=gho_old\n");
	const r = await run(["login"], { root, url, token: "", github: gh, envFile });
	assert.equal(r.code, 0, r.out.error);
	assert.equal(await readFile(envFile, "utf8"), "REVIEW_BOARD_URL=https://boards.example\nREVIEW_BOARD_GITHUB_TOKEN=gho_alice\n", "the old token is replaced, other settings stay");
	assert.equal((await stat(envFile)).mode & 0o777, 0o600, "only the user reads the token");
	assert.ok(!JSON.stringify(r.out).includes("gho_alice"), "the token is not printed");
	const [code] = asked.filter((a) => a.path === "/login/device/code");
	assert.deepEqual(code.form, { client_id: "Ov23liU7Dzen9QQd4ljB" }, "the server's client id, and no scope");
});

// A review dir with one live HTML card.
const board = async (name) => {
	const dir = path.join(root, name);
	await cli("init", dir, "T", ui);
	await writeFile(path.join(dir, "ui", "proto", "x.html"), "<!doctype html><body style='margin:0;background:#3c3'>live</body>");
	await writeFile(path.join(dir, "ui", "manifest.json"), JSON.stringify([{ id: "ui-live", kind: "html", element: "Live", problem: "p", change: "c", before: "proto/x.html", after: "proto/x.html", viewport: "mobile", h: 200 }]));
	return dir;
};

test("a wrong board key on an HTML upload is reported, not taken for a missing sign-in", async () => {
	const dir = await board("h-key");
	await cli("build", dir);
	const file = path.join(dir, "board.json");
	await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), key: "not-the-key" }));
	const r = await run(["build", dir], { root, url, token: "", githubToken: "gho_alice" });
	assert.equal(r.code, 1);
	assert.match(r.out.error, /wrong board key/);
	assert.match(await readFile(path.join(dir, "out", "board.json"), "utf8"), /"kind":"html"/, "the cards were not shot as a fallback");
});

test("build publishes html cards live with a GitHub token, and as WebP shots with the login hint without one", async () => {
	const live = await run(["build", await board("h1")], { root, url, token: "", githubToken: "gho_alice" });
	assert.equal(live.code, 0, live.out.error);
	assert.equal(live.out.hint, undefined);
	const page = await (await fetch(live.out.url)).text();
	assert.match(page, /"kind":"html"/);
	assert.match(page, /"htmlBy":"alice"/);
	assert.equal((await fetch(new URL("html/ui-live-after.html", live.out.url), { headers: { "sec-fetch-dest": "iframe" } })).status, 200);

	for (const githubToken of ["gho_revoked", ""]) {
		const r = await run(["build", await board(`h-${githubToken || "none"}`)], { root, url, token: "", githubToken });
		assert.equal(r.code, 0, r.out.error);
		assert.match(r.out.hint, /! bin\/review-board login/, `token ${githubToken || "none"}: the reply tells how to turn live HTML on`);
		assert.match(await (await fetch(r.out.url)).text(), /"kind":"image"/, "the review still goes up, as shots");
		assert.equal((await fetch(new URL("img/ui-live-after.webp", r.out.url))).status, 200);
	}
});
