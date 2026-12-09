// The Worker as agents, the board's owner and the service's admin reach it over HTTP, run locally
// by wrangler with the real wrangler.jsonc (R2 and the Durable Objects are simulated by workerd).
// Run: docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { unstable_startWorker } from "wrangler";

const ADMIN = "admin-token";
// Stands in for api.github.com/user: two signed-in users, every other token is refused.
const LOGINS = { "gho_alice": "alice", "gho_bob": "bob" };
const github = createServer((req, res) => {
	const login = req.url === "/user" && LOGINS[req.headers.authorization?.replace(/^Bearer /, "")];
	res.writeHead(login ? 200 : 401, { "content-type": "application/json" });
	res.end(JSON.stringify(login ? { login, id: 1 } : { message: "Bad credentials" }));
}).listen(0, "127.0.0.1");
const GITHUB_API = await new Promise((r) => github.once("listening", () => r(`http://127.0.0.1:${github.address().port}`)));
const SANDBOX = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'";
const page = (title) => `<!doctype html><title>${title}</title><button onclick="this.textContent='hi'">${title}</button>`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The smallest byte run the Worker takes for WebP: a RIFF header naming WEBP.
const webp = (size = 16) => {
	const b = new Uint8Array(size);
	b.set(new TextEncoder().encode("RIFF"), 0);
	b.set(new TextEncoder().encode("WEBPVP8 "), 8);
	return b;
};
const data = (extra = {}) => ({
	title: "Board",
	lead: "Lead",
	groups: { ui: "UI", copy: "Copy" },
	items: [
		{ id: "ui-a", group: "ui", kind: "image", element: "Hero", problem: "p", change: "c", before: "img/ui-a-before.webp", after: "img/ui-a-after.webp", bw: 600, bh: 200, aw: 600, ah: 200, scale: 2 },
		{ id: "copy-a", group: "copy", kind: "text", element: "CTA", problem: "p", change: "c", before: "Get started", after: "Start" },
	],
	...extra,
});
const htmlItem = (extra = {}) => ({ id: "ui-live", group: "ui", kind: "html", element: "Live", problem: "p", change: "c", before: "html/ui-live-before.html", after: "html/ui-live-after.html", w: 1280, h: 600, ...extra });

const start = (vars = {}) =>
	unstable_startWorker({
		config: new URL("./wrangler.jsonc", import.meta.url).pathname,
		bindings: Object.fromEntries(Object.entries({ API_TOKEN: ADMIN, GITHUB_API, ...vars }).map(([k, value]) => [k, { type: "plain_text", value }])),
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});

// One client per running Worker: `ip` is the address the Worker sees (CF-Connecting-IP).
const client = (base, ip = "203.0.113.1") => {
	const call = (p, { method = "GET", body, auth, headers } = {}) =>
		fetch(`${base}${p}`, {
			method,
			body: body === undefined || body instanceof Uint8Array || typeof body === "string" ? body : JSON.stringify(body),
			headers: { "cf-connecting-ip": ip, ...(auth && { authorization: `Bearer ${auth}` }), ...headers },
		});
	const create = (auth) => call("/api/boards", { method: "POST", auth });
	return {
		call,
		create,
		async board(auth) {
			const r = await create(auth);
			assert.equal(r.status, 200, await r.clone().text());
			return r.json();
		},
		img: ({ id, key }, name, bytes = webp()) => call(`/api/boards/${id}/img/${name}`, { method: "PUT", body: bytes, auth: key }),
		html: ({ id, key }, name, body = page(name), gh = "gho_alice") => call(`/api/boards/${id}/html/${name}`, { method: "PUT", body, auth: key, headers: gh && { "x-github-token": gh } }),
		// What a browser sends for <iframe src>; a link opened as a page says "document".
		frame: (id, name, dest = "iframe") => call(`/b/${id}/html/${name}`, { headers: dest && { "sec-fetch-dest": dest } }),
		publish: ({ id, key }, body = data()) => call(`/api/boards/${id}/board.json`, { method: "PUT", body, auth: key }),
		votes: ({ id, key }) => call(`/api/boards/${id}`, { auth: key }),
		vote: (id, p, method = "GET", body) => call(`/b/${id}/api/${p}`, { method, body }),
	};
};

let worker, api;
before(async () => {
	worker = await start();
	api = client((await worker.url).origin);
});
after(async () => {
	await worker?.dispose();
	github.close();
});

test("anyone creates a board without a token and publishes it with the board's own key", async () => {
	const res = await api.create();
	assert.equal(res.status, 200);
	const b = await res.json();
	assert.match(b.id, UUID, "the link id is a random UUID");
	assert.ok(b.key.length >= 40, "the key is a long random secret");
	assert.equal((await api.img(b, "ui-a-before.webp")).status, 200);
	assert.equal((await api.publish(b)).status, 200);

	const page = await api.call(`/b/${b.id}/`);
	assert.equal(page.status, 200);
	assert.match(page.headers.get("content-type"), /text\/html/);
	assert.equal(page.headers.get("referrer-policy"), "no-referrer", "the link is the key; it must not leak");
	const html = await page.text();
	assert.match(html, /^<!doctype html>/i);
	assert.match(html, /<title>Board<\/title>/);
	const img = await api.call(`/b/${b.id}/img/ui-a-before.webp`);
	assert.equal(img.headers.get("content-type"), "image/webp");
	assert.deepEqual(new Uint8Array(await img.arrayBuffer()), webp());
});

test("a board takes uploads and gives votes only to its own key", async () => {
	const b = await api.board();
	const other = await api.board();
	for (const auth of [undefined, "nope", other.key, ADMIN]) {
		assert.equal((await api.publish({ id: b.id, key: auth })).status, 401, `publish with ${auth}`);
		assert.equal((await api.img({ id: b.id, key: auth }, "a.webp")).status, 401, `image with ${auth}`);
		assert.equal((await api.votes({ id: b.id, key: auth })).status, 401, `votes with ${auth}`);
	}
	assert.equal((await api.publish({ id: crypto.randomUUID(), key: b.key })).status, 404, "an unknown board is not created by an upload");
	assert.equal((await api.call(`/b/${b.id}/`)).status, 404, "nothing is served before the first publish");
});

test("the page is the Worker's own template, with no script from the data; uploaded HTML lives only under /html/", async () => {
	const b = await api.board();
	assert.equal((await api.call(`/api/boards/${b.id}/index.html`, { method: "PUT", body: "<script>x</script>", auth: b.key, headers: { "x-github-token": "gho_alice" } })).status, 404, "HTML goes only to html/<name>.html");
	assert.equal((await api.html(b, "x.htm")).status, 404);
	assert.equal((await api.img(b, "x.webp", new TextEncoder().encode("<!doctype html><script>"))).status, 415, "images must be WebP");
	assert.equal((await api.img(b, "..%2Fboard.json")).status, 404);

	const evil = "</script><script>alert(1)</script>";
	const bad = await api.publish(b, data({ items: [{ ...data().items[0], bw: '1"><script>alert(1)</script>' }] }));
	assert.equal(bad.status, 400, "numbers must be numbers: they land in style attributes");
	assert.match((await bad.json()).error, /ui-a: bw/);
	assert.equal((await api.publish(b, data({ items: [{ ...data().items[0], before: "https://evil.example/x.webp" }] }))).status, 400, "images come only from the board");
	assert.equal((await api.publish(b, data({ items: [{ ...data().items[1], group: "nope" }] }))).status, 400, "items belong to a listed group");
	assert.equal((await api.publish(b, "not json")).status, 400);

	assert.equal((await api.publish(b, data({ title: evil, items: [{ ...data().items[1], change: evil, extra: "<b>" }] }))).status, 200);
	const res = await api.call(`/b/${b.id}/`);
	const html = await res.text();
	const nonce = res.headers.get("content-security-policy").match(/script-src 'nonce-([^']+)'/)?.[1];
	assert.ok(nonce, "scripts run only with the response's nonce");
	assert.doesNotMatch(res.headers.get("content-security-policy"), /unsafe-inline'?[^;]*script|script-src[^;]*unsafe/, "no inline script without the nonce");
	// Data sits inside the page's script as JSON with "</" escaped, so every "</script>" in the page
	// closes one of the page's own nonce-carrying scripts and the data can never open its own.
	const opened = html.split(`<script nonce="${nonce}">`).length - 1;
	assert.ok(opened >= 2, "the page script and the shim carry the nonce");
	assert.equal(html.split("</script>").length - 1, opened, "the data cannot close the page's script");
	assert.match(html, /<title>&lt;\/script&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/, "the title is escaped text");
	assert.doesNotMatch(html, /extra/, "fields the page does not use are dropped");
	assert.notEqual(nonce, (await api.call(`/b/${b.id}/`)).headers.get("content-security-policy").match(/nonce-([^']+)/)[1], "a fresh nonce per response");
	assert.match(res.headers.get("content-security-policy"), /(^|; )frame-src 'self'(;|$)/, "the page frames only its own HTML cards");
});

test("uploaded HTML is served only into an iframe, sandboxed to an opaque origin with no network", async () => {
	const b = await api.board();
	assert.equal((await api.html(b, "ui-live-before.html")).status, 200);
	const res = await api.frame(b.id, "ui-live-before.html");
	assert.equal(res.status, 200);
	assert.equal(await res.text(), page("ui-live-before.html"));
	assert.match(res.headers.get("content-type"), /^text\/html/);
	assert.equal(res.headers.get("content-security-policy"), SANDBOX, "scripts run, but without its origin, forms, popups, top navigation or network");
	for (const [h, v] of [["cache-control", "no-store"], ["referrer-policy", "no-referrer"], ["x-robots-tag", "noindex"], ["x-content-type-options", "nosniff"]]) assert.equal(res.headers.get(h), v, h);
	for (const dest of ["document", "script", "", null])
		assert.equal((await api.frame(b.id, "ui-live-before.html", dest)).status, 404, `a link opened as a page shows nothing (Sec-Fetch-Dest: ${dest})`);
	assert.equal((await api.frame(b.id, "missing.html")).status, 404);
});

test("HTML uploads need the board's key and a GitHub sign-in, and one board takes one author", async () => {
	const b = await api.board();
	assert.equal((await api.html({ id: b.id, key: "nope" }, "a.html")).status, 401, "the board key first");
	assert.equal((await api.html(b, "big.html", "x".repeat(256 * 1024 + 1), "gho_bob")).status, 413);
	assert.equal((await api.frame(b.id, "big.html")).status, 404);
	for (const gh of [null, "gho_wrong"]) {
		const r = await api.html(b, "a.html", page("a"), gh);
		assert.equal(r.status, 401, `token ${gh}`);
		assert.match((await r.json()).error, /bin\/review-board login/, "the error says how to sign in");
	}
	assert.equal((await api.html(b, "a.html")).status, 200, "alice signs the board's first HTML: bob's refused upload did not sign it");
	const other = await api.html(b, "b.html", page("b"), "gho_bob");
	assert.equal(other.status, 403, "another login cannot add HTML to alice's board");
	assert.match((await other.json()).error, /alice/);
	assert.equal((await api.frame(b.id, "b.html")).status, 404, "nothing was stored");
	assert.equal((await api.html(b, "big.html", "x".repeat(256 * 1024 + 1))).status, 413, "at most 256 KB a file");
	assert.equal((await api.html(b, "max.html", "x".repeat(256 * 1024))).status, 200);
});

test("a board shows HTML cards only for files uploaded to it, and names their author", async () => {
	const b = await api.board();
	const bad = await api.publish(b, data({ items: [htmlItem()] }));
	assert.equal(bad.status, 400, "an html card cannot point at a file the board does not have");
	assert.match((await bad.json()).error, /ui-live: before/);
	await api.html(b, "ui-live-before.html");
	assert.equal((await api.publish(b, data({ items: [htmlItem()] }))).status, 400, "both files must be there");
	await api.html(b, "ui-live-after.html");
	assert.equal((await api.publish(b, data({ items: [htmlItem({ before: "img/ui-a-before.webp" })] }))).status, 400, "html cards take html files only");
	assert.equal((await api.publish(b, data({ items: [htmlItem({ h: "600px" })] }))).status, 400, "sizes are numbers");
	assert.equal((await api.publish(b, data({ items: [htmlItem()], htmlBy: "mallory" }))).status, 200);
	const html = await (await api.call(`/b/${b.id}/`)).text();
	assert.ok(html.includes('"htmlBy":"alice"'), "the author is the login GitHub vouched for");
	assert.doesNotMatch(html, /mallory/, "not a name from the uploaded data");

	const plain = await api.board();
	await api.publish(plain);
	assert.doesNotMatch(await (await api.call(`/b/${plain.id}/`)).text(), /"htmlBy":/, "boards without HTML name nobody");
});

test("/api/config gives the GitHub app's client id; without one, HTML is off", async () => {
	assert.deepEqual(await (await api.call("/api/config")).json(), { html: true, github_client_id: "Ov23liU7Dzen9QQd4ljB" }, "from the vars in wrangler.jsonc");
	const w = await start({ GITHUB_CLIENT_ID: "" });
	const c = client((await w.url).origin);
	try {
		assert.deepEqual(await (await c.call("/api/config")).json(), { html: false, github_client_id: null });
		const b = await c.board();
		const r = await c.html(b, "a.html");
		assert.equal(r.status, 501);
		assert.match((await r.json()).error, /HTML/);
	} finally {
		await w.dispose();
	}
});

test("votes, comments and Done persist per board and come back to the board's key", async () => {
	const b = await api.board();
	const other = await api.board();
	await api.publish(b);
	await api.publish(other);

	assert.equal((await api.vote(b.id, "decisions/ui-a", "PUT", { status: "yes", at: 2 })).status, 200);
	const { id: cid } = await (await api.vote(b.id, "comments", "POST", { item: "ui-a", text: "Darker", at: 5 })).json();
	await api.vote(b.id, "comments", "POST", { item: "ui-a", text: "Earlier", at: 1 });
	await api.vote(b.id, "state/done", "PUT", { at: 9 });
	await api.vote(b.id, "decisions/ui-b", "PUT", { status: "no", at: 3 });
	assert.equal((await api.vote(b.id, "decisions/ui-b", "DELETE")).status, 200);

	const comments = await (await api.vote(b.id, "comments")).json();
	assert.deepEqual(comments.map((c) => c.data.text), ["Earlier", "Darker"], "the board reads comments in time order");
	assert.deepEqual(await (await api.vote(b.id, "decisions")).json(), [{ id: "ui-a", data: { status: "yes", at: 2 } }]);

	const back = await (await api.votes(b)).json();
	assert.deepEqual(back.decisions, { "ui-a": { status: "yes", at: 2 } });
	assert.deepEqual(back.comments[cid], { item: "ui-a", text: "Darker", at: 5 });
	assert.deepEqual(back.state, { done: { at: 9 } });
	assert.deepEqual(await (await api.votes(other)).json(), { decisions: {}, comments: {}, state: {} }, "boards do not share votes");
});

test("votes go only to published boards and known collections", async () => {
	assert.equal((await api.vote(crypto.randomUUID(), "decisions/x", "PUT", { status: "yes" })).status, 404, "no storage for an unknown id");
	const b = await api.board();
	assert.equal((await api.vote(b.id, "decisions/x", "PUT", { status: "yes" })).status, 404, "nor for a board not published yet");
	await api.publish(b);
	assert.equal((await api.vote(b.id, "passwords/x", "PUT", {})).status, 404);
	assert.equal((await api.vote(b.id, "comments", "POST", "x".repeat(1_100_000))).status, 413);
	assert.equal((await api.vote(b.id, "comments", "POST", "x")).status, 400, "a body that is not JSON");
	assert.equal((await api.call("/b/dpklkV5UMDz5UunBZXKAY0Dm/")).status, 404, "ids are UUIDs only");
});

test("publishing sets the board to expire after the retention period", async () => {
	const b = await api.board();
	const t0 = Date.now();
	const { expires } = await (await api.publish(b)).json();
	const days = (Date.parse(expires) - t0) / 864e5;
	assert.ok(days > 89.99 && days < 90.01, `90 days by default, got ${days}`);
	await new Promise((r) => setTimeout(r, 20));
	const again = await (await api.publish(b)).json();
	assert.ok(Date.parse(again.expires) > Date.parse(expires), "a rebuild moves the date forward");
});

test("the page carries the server's deletion date, for the owner's list of past reviews", async () => {
	const b = await api.board();
	await api.publish(b);
	const { expires } = await (await api.publish(b, data({ expires: "2099-01-01T00:00:00.000Z" }))).json();
	const html = await (await api.call(`/b/${b.id}/`)).text();
	assert.ok(html.includes(`"expires":"${expires}"`), "the date of the latest publish, not one from the uploaded data");
	assert.doesNotMatch(html, /2099-01-01/);
});

test("a board's key deletes the board before it expires", async () => {
	const b = await api.board();
	const other = await api.board();
	await api.img(b, "a.webp");
	await api.html(b, "a.html");
	await api.publish(b);
	assert.equal((await api.call(`/api/boards/${b.id}`, { method: "DELETE", auth: other.key })).status, 401, "not with another board's key");
	assert.equal((await api.call(`/api/boards/${b.id}`, { method: "DELETE", auth: b.key })).status, 200);
	assert.equal((await api.call(`/b/${b.id}/`)).status, 404, "the page is gone");
	assert.equal((await api.call(`/b/${b.id}/img/a.webp`)).status, 404, "its images are gone");
	assert.equal((await api.frame(b.id, "a.html")).status, 404, "its HTML is gone");
	assert.equal((await api.votes(b)).status, 404, "its votes and key are gone");
});

test("the admin deletes any board, and only the admin", async () => {
	const b = await api.board();
	await api.img(b, "a.webp");
	await api.publish(b);
	assert.equal((await api.call(`/api/admin/boards/${b.id}`, { method: "DELETE", auth: b.key })).status, 401, "a board key is not admin");
	assert.equal((await api.call(`/api/admin/boards/${b.id}`, { method: "DELETE", auth: ADMIN })).status, 200);
	assert.equal((await api.call(`/b/${b.id}/`)).status, 404, "the page is gone");
	assert.equal((await api.call(`/b/${b.id}/img/a.webp`)).status, 404, "its images are gone");
	assert.equal((await api.publish(b)).status, 404, "its key no longer works");
});

test("creating a board with a wrong admin token is refused, not taken as public", async () => {
	const r = await api.create("not-the-token");
	assert.equal(r.status, 401);
	assert.match((await r.json()).error, /admin token/);
});

test("a banned IP can neither create nor upload until it is allowed again", async () => {
	const ip = "198.51.100.7";
	const banned = client((await worker.url).origin, ip);
	const b = await banned.board();
	assert.equal((await api.call(`/api/admin/bans/${ip}`, { method: "PUT", auth: "nope" })).status, 401);
	assert.equal((await api.call(`/api/admin/bans/${ip}`, { method: "PUT", auth: ADMIN })).status, 200);
	assert.equal((await banned.create()).status, 403);
	assert.equal((await banned.publish(b)).status, 403);
	assert.equal((await banned.img(b, "a.webp")).status, 403);
	assert.equal((await api.create()).status, 200, "other addresses are not affected");
	assert.equal((await api.call(`/api/admin/bans/${ip}`, { method: "DELETE", auth: ADMIN })).status, 200);
	assert.equal((await banned.publish(b)).status, 200);
});

test("limits: boards per IP per hour, images and bytes per board; the admin skips the hourly limit", async () => {
	const w = await start({ CREATE_LIMIT_PER_HOUR: "2", BOARD_MAX_IMAGES: "2", BOARD_MAX_MB: "0.0001" });
	const c = client((await w.url).origin, "192.0.2.1");
	try {
		assert.equal((await c.create()).status, 200);
		assert.equal((await c.create()).status, 200);
		const third = await c.create();
		assert.equal(third.status, 429);
		assert.match((await third.json()).error, /2 boards per hour/);
		assert.equal((await client((await w.url).origin, "192.0.2.2").create()).status, 200, "the limit is per address");
		const b = await c.board(ADMIN);

		assert.equal((await c.img(b, "a.webp", webp(40))).status, 200);
		assert.equal((await c.img(b, "a.webp", webp(40))).status, 200, "replacing an image does not count it twice");
		assert.equal((await c.img(b, "b.webp", webp(40))).status, 200);
		assert.equal((await c.img(b, "c.webp", webp(16))).status, 413, "at most 2 images");
		assert.equal((await c.img(b, "b.webp", webp(80))).status, 413, "at most 0.0001 MB (104 bytes) in all");
		assert.equal((await c.html(b, "a.html", "x".repeat(30))).status, 413, "HTML counts toward the same bytes");
		assert.equal((await c.html(b, "a.html", "x".repeat(20))).status, 200, "but not toward the image count");
	} finally {
		await w.dispose();
	}
});

test("with public uploads off, only the admin creates boards", async () => {
	const w = await start({ PUBLIC_UPLOADS: "false" });
	const c = client((await w.url).origin);
	try {
		const r = await c.create();
		assert.equal(r.status, 403);
		assert.match((await r.json()).error, /public uploads are off/);
		const b = await c.board(ADMIN);
		assert.equal((await c.publish(b)).status, 200, "boards made by the admin work as usual");
	} finally {
		await w.dispose();
	}
});

test("an expired board loses its page, images, votes and key", async () => {
	// 0.00003 days ≈ 2.6 s, so the board's alarm fires during the test.
	const w = await start({ RETENTION_DAYS: "0.00003" });
	const c = client((await w.url).origin);
	try {
		const b = await c.board();
		await c.img(b, "a.webp");
		await c.publish(b);
		assert.equal((await c.vote(b.id, "decisions/x", "PUT", { status: "yes" })).status, 200);
		await new Promise((r) => setTimeout(r, 5000));
		assert.equal((await c.call(`/b/${b.id}/`)).status, 404, "the page is gone");
		assert.equal((await c.call(`/b/${b.id}/img/a.webp`)).status, 404, "its images are gone");
		assert.equal((await c.votes(b)).status, 404, "its votes and key are gone");
	} finally {
		await w.dispose();
	}
});
