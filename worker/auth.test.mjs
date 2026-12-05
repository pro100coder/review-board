// GitHub sign-in, CLI tokens and private boards, with GitHub played by a local server.
// Run: docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { unstable_startWorker } from "wrangler";

const ADMIN = "admin-token";
// GitHub's two calls: the code becomes a token, the token names the account.
const USERS = { alice: { id: 101, login: "alice" }, bob: { id: 202, login: "bob" } };
let github, worker, base;
before(async () => {
	github = createServer(async (req, res) => {
		res.setHeader("content-type", "application/json");
		if (req.method === "POST" && req.url === "/login/oauth/access_token") {
			let body = "";
			for await (const c of req) body += c;
			const { code, client_secret } = JSON.parse(body);
			return res.end(JSON.stringify(client_secret === "gh-secret" && USERS[code] ? { access_token: `t-${code}` } : { error: "bad_verification_code" }));
		}
		if (req.url === "/user") {
			const who = USERS[req.headers.authorization?.replace("Bearer t-", "")];
			res.statusCode = who ? 200 : 401;
			return res.end(JSON.stringify(who ?? {}));
		}
		res.statusCode = 404;
		res.end("{}");
	}).listen(0, "127.0.0.1");
	await new Promise((r) => github.once("listening", r));
	const gh = `http://127.0.0.1:${github.address().port}`;
	const vars = { API_TOKEN: ADMIN, GITHUB_CLIENT_ID: "gh-client", GITHUB_CLIENT_SECRET: "gh-secret", GITHUB_URL: gh, GITHUB_API: gh };
	worker = await unstable_startWorker({
		config: new URL("./wrangler.jsonc", import.meta.url).pathname,
		bindings: Object.fromEntries(Object.entries(vars).map(([k, value]) => [k, { type: "plain_text", value }])),
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});
	base = (await worker.url).origin;
});
after(async () => {
	await worker?.dispose();
	github?.close();
});

const call = (p, { method = "GET", body, auth, cookie, origin, headers = {} } = {}) =>
	fetch(`${base}${p}`, {
		method,
		redirect: "manual",
		body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
		headers: { "cf-connecting-ip": "203.0.113.9", ...(auth && { authorization: `Bearer ${auth}` }), ...(cookie && { cookie }), ...(origin && { origin }), ...headers },
	});
// The browser's part of the sign-in: follow /auth/login to GitHub and back with the user's code.
async function signIn(user, next = "/auth/") {
	const go = await call(`/auth/login?next=${encodeURIComponent(next)}`);
	assert.equal(go.status, 302);
	const to = new URL(go.headers.get("location"));
	const state = go.headers.get("set-cookie").match(/rb_state=([^;]+)/)[1];
	const back = await call(`/auth/callback?code=${user}&state=${to.searchParams.get("state")}`, { cookie: `rb_state=${state}` });
	assert.equal(back.status, 302, await back.text());
	return { cookie: back.headers.getSetCookie().find((c) => c.startsWith("rb_session=")).split(";")[0], location: back.headers.get("location"), setCookie: back.headers.getSetCookie() };
}
async function cliToken(cookie) {
	const r = await call("/auth/token", { method: "POST", cookie, origin: base });
	assert.equal(r.status, 200);
	return (await r.text()).match(/REVIEW_BOARD_TOKEN=(rbu_\S+?)</)[1];
}
const webp = () => Uint8Array.from([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBPVP8 ")]);
const board = (auth) => call("/api/boards", { method: "POST", auth }).then((r) => r.json());
const data = { title: "Secret plan", lead: "", groups: { ui: "UI" }, items: [{ id: "ui-a", group: "ui", kind: "image", element: "E", problem: "p", change: "c", after: "img/a.webp", aw: 10, ah: 10, scale: 2, live: "proto/a.html" }] };
async function publish(b, headers) {
	await call(`/api/boards/${b.id}/img/a.webp`, { method: "PUT", body: webp(), auth: b.key, headers });
	await call(`/api/boards/${b.id}/proto/a.html`, { method: "PUT", body: "<p>live</p>", auth: b.key, headers });
	return call(`/api/boards/${b.id}/board.json`, { method: "PUT", body: data, auth: b.key, headers });
}

test("signing in with GitHub gives a session; the account page makes a CLI token that replaces the last one", async () => {
	const go = await call("/auth/login?next=/b/00000000-0000-4000-8000-000000000000/");
	const to = new URL(go.headers.get("location"));
	assert.equal(to.pathname, "/login/oauth/authorize");
	assert.equal(to.searchParams.get("client_id"), "gh-client");
	assert.equal(to.searchParams.get("redirect_uri"), `${base}/auth/callback`);
	assert.equal(to.searchParams.get("scope"), null, "no access to repositories or anything else");
	assert.equal((await call(`/auth/callback?code=alice&state=forged`, { cookie: "rb_state=real.x" })).status, 400, "the state must be the one this browser was given");

	const s = await signIn("alice", "/b/00000000-0000-4000-8000-000000000000/");
	assert.equal(s.location, "/b/00000000-0000-4000-8000-000000000000/", "back to the board that asked");
	assert.match(s.setCookie.find((c) => c.startsWith("rb_session=")), /HttpOnly; SameSite=Lax/);
	assert.equal((await signIn("alice", "https://evil.example/")).location, "/auth/", "never an open redirect");
	assert.match(await (await call("/auth/", { cookie: s.cookie })).text(), /Signed in as <b>alice<\/b>/);

	assert.equal((await call("/auth/token", { method: "POST", cookie: s.cookie, origin: "https://evil.example" })).status, 403, "only from this server's own page");
	const first = await cliToken(s.cookie);
	assert.equal((await call("/api/boards", { method: "POST", auth: first })).status, 200);
	const second = await cliToken(s.cookie);
	const old = await call("/api/boards", { method: "POST", auth: first });
	assert.equal(old.status, 401, "a new token revokes the old one");
	assert.match((await old.json()).error, /\/auth\//);
	assert.equal((await call("/api/boards", { method: "POST", auth: second })).status, 200);

	const out = await call("/auth/logout", { method: "POST", cookie: s.cookie, origin: base });
	assert.equal(out.status, 302);
	assert.doesNotMatch(await (await call("/auth/", { cookie: s.cookie })).text(), /Signed in/, "signing out ends the session");
});

test("a board made with a CLI token opens only for its GitHub account", async () => {
	const alice = await signIn("alice");
	const bob = await signIn("bob");
	const b = await board(await cliToken(alice.cookie));
	const pub = await publish(b);
	assert.equal(pub.status, 200);
	assert.equal((await pub.json()).private, true, "build tells the agent the board is private");

	const anon = await call(`/b/${b.id}/`);
	assert.equal(anon.status, 403);
	const closed = await anon.text();
	assert.doesNotMatch(closed, /Secret plan/, "nothing of the board shows");
	assert.match(closed, new RegExp(`/auth/login\\?next=%2Fb%2F${b.id}%2F`), "a way to sign in and come back");
	const other = await call(`/b/${b.id}/`, { cookie: bob.cookie });
	assert.equal(other.status, 403);
	assert.match(await other.text(), /signed in as <b>bob<\/b>/);
	for (const p of ["img/a.webp", "proto/a.html", "api/decisions", "api/comments"]) {
		assert.equal((await call(`/b/${b.id}/${p}`, { headers: { "sec-fetch-dest": "iframe" } })).status, 404, `${p} is closed too`);
		assert.equal((await call(`/b/${b.id}/${p}`, { cookie: bob.cookie, headers: { "sec-fetch-dest": "iframe" } })).status, 404, `${p} for another account`);
	}
	assert.equal((await call(`/b/${b.id}/api/decisions/ui-a`, { method: "PUT", body: { status: "yes" } })).status, 404, "nobody else votes");

	const own = await call(`/b/${b.id}/`, { cookie: alice.cookie });
	assert.equal(own.status, 200);
	assert.match(await own.text(), /"access":\{"private":true,"you":true\}/, "the page knows its owner is looking");
	assert.equal((await call(`/b/${b.id}/proto/a.html`, { cookie: alice.cookie, headers: { "sec-fetch-dest": "iframe" } })).status, 200);
	assert.equal((await call(`/b/${b.id}/api/decisions/ui-a`, { method: "PUT", body: { status: "yes" }, cookie: alice.cookie })).status, 200);
	assert.equal((await call(`/api/boards/${b.id}`, { auth: b.key })).status, 200, "the agent reads decisions with the board key as before");
});

test("the owner opens a private board to anyone with the link, and closes it again", async () => {
	const alice = await signIn("alice");
	const bob = await signIn("bob");
	const b = await board(await cliToken(alice.cookie));
	await publish(b);
	const access = (cookie, body, origin = base) => call(`/b/${b.id}/access`, { method: "PUT", body, cookie, origin });
	assert.equal((await access(undefined, { private: false })).status, 404, "for anyone else a private board is not there");
	assert.equal((await access(bob.cookie, { private: false })).status, 404, "only the owner");
	assert.equal((await access(alice.cookie, { private: false }, "https://evil.example")).status, 403, "only from the board itself");
	assert.equal((await access(alice.cookie, { private: "no" })).status, 400);
	assert.equal((await access(alice.cookie, { private: false })).status, 200);
	const open = await call(`/b/${b.id}/`);
	assert.equal(open.status, 200, "open to the link");
	assert.match(await open.text(), /"access":\{"private":false,"you":false\}/);
	assert.equal((await access(alice.cookie, { private: true })).status, 200);
	assert.equal((await call(`/b/${b.id}/`)).status, 403);
	assert.equal((await (await publish(b)).json()).private, true, "a rebuild keeps the owner's choice");
});

test("a CLI token claims an anonymous board: it turns private and takes live prototypes", async () => {
	const alice = await signIn("alice");
	const token = await cliToken(alice.cookie);
	const b = await board();
	assert.equal((await publish(b)).status, 200, "anonymous: published without its prototype");
	assert.equal((await call(`/b/${b.id}/`)).status, 200);
	assert.equal((await call(`/api/boards/${b.id}/proto/a.html`, { method: "PUT", body: "<p/>", auth: b.key })).status, 403);
	const claimed = await publish(b, { "x-review-board-token": token });
	assert.equal((await claimed.json()).private, true);
	assert.equal((await call(`/b/${b.id}/proto/a.html`, { cookie: alice.cookie, headers: { "sec-fetch-dest": "iframe" } })).status, 200, "the prototype went in");
	assert.equal((await call(`/b/${b.id}/`)).status, 403, "and the board is now private");
	assert.equal((await call(`/api/boards/${b.id}/board.json`, { method: "PUT", body: data, auth: b.key, headers: { "x-review-board-token": "rbu_1_" + "0".repeat(64) } })).status, 401, "a wrong token is an error, not ignored");
	const bobToken = await cliToken((await signIn("bob")).cookie);
	assert.equal((await publish(b, { "x-review-board-token": bobToken })).status, 200);
	assert.equal((await call(`/b/${b.id}/`, { cookie: alice.cookie })).status, 200, "a claimed board stays with its first owner");
});

test("the admin learns who owns an abusive board and bans that GitHub account", async () => {
	const alice = await signIn("alice");
	const token = await cliToken(alice.cookie);
	const b = await board(token);
	await publish(b);
	const del = await call(`/api/admin/boards/${b.id}`, { method: "DELETE", auth: ADMIN });
	assert.deepEqual(await del.json(), { ok: true, owner: { github: "101", login: "alice" } });
	assert.equal((await call("/api/admin/bans/github/101", { method: "PUT", auth: "nope" })).status, 401);
	assert.equal((await call("/api/admin/bans/github/101", { method: "PUT", auth: ADMIN })).status, 200);
	const refused = await call("/api/boards", { method: "POST", auth: token });
	assert.equal(refused.status, 403);
	assert.match((await refused.json()).error, /banned/);
	const other = await board(token).catch(() => null);
	assert.equal(other?.id, undefined);
	assert.equal((await signIn("alice").catch((e) => e)).constructor, assert.AssertionError, "a banned account cannot sign in");
	assert.equal((await call("/api/admin/bans/github/101", { method: "DELETE", auth: ADMIN })).status, 200);
	assert.equal((await call("/api/boards", { method: "POST", auth: token })).status, 200, "allowed again");
});

test("boards made with the admin token stay open by link and take live prototypes", async () => {
	const b = await board(ADMIN);
	const r = await publish(b);
	assert.equal((await r.json()).private, false);
	assert.equal((await call(`/b/${b.id}/`)).status, 200);
	assert.equal((await call(`/b/${b.id}/proto/a.html`, { headers: { "sec-fetch-dest": "iframe" } })).status, 200);
});

test("without a GitHub app the server has no sign-in and user tokens are wrong tokens", async () => {
	const w = await unstable_startWorker({
		config: new URL("./wrangler.jsonc", import.meta.url).pathname,
		bindings: { API_TOKEN: { type: "plain_text", value: ADMIN } },
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});
	try {
		const at = (await w.url).origin;
		const r = await fetch(`${at}/auth/`);
		assert.equal(r.status, 404);
		assert.match(await r.text(), /admin token/);
		assert.equal((await fetch(`${at}/api/boards`, { method: "POST", headers: { authorization: `Bearer rbu_1_${"0".repeat(64)}` } })).status, 401);
	} finally {
		await w.dispose();
	}
});

test("on the board page, its owner sees who can open it and switches it", async () => {
	const { chromium } = await import("playwright");
	const alice = await signIn("alice");
	const b = await board(await cliToken(alice.cookie));
	await publish(b);
	const browser = await chromium.launch();
	try {
		const ctx = await browser.newContext();
		const [name, value] = alice.cookie.split("=");
		await ctx.addCookies([{ name, value, url: base }]);
		const page = await ctx.newPage();
		const errors = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.goto(`${base}/b/${b.id}/`);
		await page.locator("#ui-a .live-btn").click();
		assert.equal(await page.frameLocator("#viewer iframe").locator("p").textContent(), "live", "the frame's request carries the owner's session");
		await page.keyboard.press("Escape");
		const btn = page.locator("#access");
		assert.match(await btn.textContent(), /Private/);
		await btn.click();
		await page.waitForFunction(() => /link/.test(document.getElementById("access").textContent));
		assert.equal((await call(`/b/${b.id}/`)).status, 200, "open to anyone with the link now");
		assert.equal(await btn.getAttribute("aria-pressed"), "false");
		await btn.click();
		await page.waitForFunction(() => /Private/.test(document.getElementById("access").textContent));
		assert.equal((await call(`/b/${b.id}/`)).status, 403);
		assert.deepEqual(errors, []);

		const guest = await (await browser.newContext()).newPage();
		await call(`/b/${b.id}/access`, { method: "PUT", body: { private: false }, cookie: alice.cookie, origin: base });
		await guest.goto(`${base}/b/${b.id}/`);
		assert.ok(await guest.locator("#access").isHidden(), "only the owner sees the switch");
	} finally {
		await browser.close();
	}
});
