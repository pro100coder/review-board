// The Worker as agents, the board's owner and the service's admin reach it over HTTP, run locally
// by wrangler with the real wrangler.jsonc (R2 and the Durable Objects are simulated by workerd).
// Run: docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { unstable_startWorker } from "wrangler";

const ADMIN = "admin-token";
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

const start = (vars = {}) =>
	unstable_startWorker({
		config: new URL("./wrangler.jsonc", import.meta.url).pathname,
		bindings: Object.fromEntries(Object.entries({ API_TOKEN: ADMIN, ...vars }).map(([k, value]) => [k, { type: "plain_text", value }])),
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});

// One client per running Worker: `ip` is the address the Worker sees (CF-Connecting-IP).
const client = (base, ip = "203.0.113.1") => {
	const call = (p, { method = "GET", body, auth, headers = {} } = {}) =>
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
after(() => worker?.dispose());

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

test("the page is the Worker's own template: no uploaded HTML, no script from the data", async () => {
	const b = await api.board();
	assert.equal((await api.call(`/api/boards/${b.id}/index.html`, { method: "PUT", body: "<script>x</script>", auth: b.key })).status, 404);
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
});

test("a design from scratch: cards with only the proposal publish, half a before does not", async () => {
	const b = await api.board();
	const [shot, copy] = data().items;
	const fresh = { ...shot, before: undefined, bw: undefined, bh: undefined };
	const r = await api.publish(b, data({ items: [fresh, { ...copy, before: undefined }] }));
	assert.equal(r.status, 200, await r.clone().text());
	const html = await (await api.call(`/b/${b.id}/`)).text();
	const items = JSON.parse(html.match(/const BOARD = (.*);\n/)[1]).items;
	assert.deepEqual(items.map((i) => i.before), [undefined, undefined], "no before reaches the page");
	assert.equal(items[0].after, "img/ui-a-after.webp");

	const half = await api.publish(b, data({ items: [{ ...shot, bw: undefined }] }));
	assert.equal(half.status, 400, "a before shot comes with its size");
	assert.match((await half.json()).error, /ui-a: bw/);
	assert.equal((await api.publish(b, data({ items: [{ ...copy, after: undefined }] }))).status, 400, "the proposal is always there");
});

const LIVE = "<!doctype html><button onclick=\"this.textContent='ok'\">Tap</button>";
const proto = ({ id, key }, name, body = LIVE) => api.call(`/api/boards/${id}/proto/${name}`, { method: "PUT", body, auth: key });
const liveData = (extra = {}) => data({ items: [{ ...data().items[0], live: "proto/ui-a.html", ...extra }] });

test("an anonymous board takes no live prototype; a board made with a token does", async () => {
	const anon = await api.board();
	const r = await proto(anon, "ui-a.html");
	assert.equal(r.status, 403);
	assert.match((await r.json()).error, /sign in/);
	const mine = await api.board(ADMIN);
	assert.equal((await proto(mine, "ui-a.html")).status, 200);
	assert.equal((await proto(mine, "ui-a.js")).status, 404, "only .html files under proto/");
	assert.equal((await api.publish(mine, liveData())).status, 200);
	assert.equal((await api.publish(mine, liveData({ live: "https://evil.example/x.html" }))).status, 400, "the frame shows only the board's own prototype");
});

test("a live prototype runs only inside its board page, in a sandbox without network", async () => {
	const b = await api.board(ADMIN);
	await proto(b, "ui-a.html");
	await api.publish(b, liveData());
	const page = await api.call(`/b/${b.id}/`);
	assert.match(page.headers.get("content-security-policy"), /frame-src 'self'/, "the board frames its own prototypes and nothing else");

	assert.equal((await api.call(`/b/${b.id}/proto/ui-a.html`)).status, 404, "never as a page of its own on the board's domain");
	const framed = await api.call(`/b/${b.id}/proto/ui-a.html`, { headers: { "sec-fetch-dest": "iframe" } });
	assert.equal(framed.status, 200);
	assert.equal(await framed.text(), LIVE);
	assert.match(framed.headers.get("content-type"), /^text\/html/);
	const csp = framed.headers.get("content-security-policy");
	for (const rule of ["sandbox allow-scripts", "default-src 'none'", "frame-ancestors 'self'", "form-action 'none'"]) assert.ok(csp.includes(rule), `${rule} in ${csp}`);
	assert.doesNotMatch(csp, /allow-same-origin|connect-src (?!'none')/, "no origin, no network");
	assert.equal(framed.headers.get("cache-control"), "no-store");
});

test("a live prototype has its own size limit and shares the board's budget", async () => {
	const w = await start({ BOARD_MAX_MB: "0.0001" });
	const c = client((await w.url).origin);
	try {
		const b = await c.board(ADMIN);
		const put = (name, body) => c.call(`/api/boards/${b.id}/proto/${name}`, { method: "PUT", body, auth: b.key });
		assert.equal((await put("a.html", "x".repeat(60))).status, 200);
		assert.equal((await c.img(b, "a.webp", webp(40))).status, 200);
		assert.equal((await put("b.html", "x".repeat(20))).status, 413, "images and prototypes count against one budget");
	} finally {
		await w.dispose();
	}
	const big = await proto(await api.board(ADMIN), "big.html", "x".repeat(5 * 2 ** 20 + 1));
	assert.equal(big.status, 413);
	assert.match((await big.json()).error, /5 MB/);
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
	await api.publish(b);
	assert.equal((await api.call(`/api/boards/${b.id}`, { method: "DELETE", auth: other.key })).status, 401, "not with another board's key");
	assert.equal((await api.call(`/api/boards/${b.id}`, { method: "DELETE", auth: b.key })).status, 200);
	assert.equal((await api.call(`/b/${b.id}/`)).status, 404, "the page is gone");
	assert.equal((await api.call(`/b/${b.id}/img/a.webp`)).status, 404, "its images are gone");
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
