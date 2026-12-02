// The Worker as agents and the owner reach it over HTTP, run locally by wrangler with the real
// wrangler.jsonc (R2 and the Durable Object are simulated by workerd).
// Run: docker compose run --rm board sh -c 'node --test server/*.test.mjs worker/*.test.mjs'
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { unstable_startWorker } from "wrangler";

const TOKEN = "test-token";
let worker, base;
const agent = (p, init = {}) => fetch(`${base}${p}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...init.headers } });
const owner = (p, method = "GET", body) => fetch(`${base}${p}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
const uuid = () => crypto.randomUUID();
const page = (id) => agent(`/api/boards/${id}/index.html`, { method: "PUT", body: "<!doctype html><title>B</title>" });

const start = (vars = {}) =>
	unstable_startWorker({
		config: new URL("./wrangler.jsonc", import.meta.url).pathname,
		bindings: Object.fromEntries(Object.entries({ API_TOKEN: TOKEN, ...vars }).map(([k, value]) => [k, { type: "plain_text", value }])),
		dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
	});

before(async () => {
	worker = await start();
	base = (await worker.url).origin;
});
after(() => worker?.dispose());

test("an agent with the token publishes a board the owner then opens by its link", async () => {
	const id = uuid();
	assert.equal((await page(id)).status, 200);
	assert.equal((await agent(`/api/boards/${id}/img/x-before.webp`, { method: "PUT", body: new Uint8Array([1, 2, 3]) })).status, 200);

	const res = await owner(`/b/${id}/`);
	assert.equal(res.status, 200);
	assert.match(res.headers.get("content-type"), /text\/html/);
	assert.equal(res.headers.get("referrer-policy"), "no-referrer", "the link is the key; it must not leak");
	assert.equal(await res.text(), "<!doctype html><title>B</title>");
	const img = await owner(`/b/${id}/img/x-before.webp`);
	assert.equal(img.headers.get("content-type"), "image/webp");
	assert.deepEqual(new Uint8Array(await img.arrayBuffer()), new Uint8Array([1, 2, 3]));
});

test("uploads and vote export refuse a missing or wrong token", async () => {
	const id = uuid();
	assert.equal((await fetch(`${base}/api/boards/${id}/index.html`, { method: "PUT", body: "x" })).status, 401);
	assert.equal((await agent(`/api/boards/${id}/index.html`, { method: "PUT", body: "x", headers: { authorization: "Bearer nope" } })).status, 401);
	assert.equal((await owner(`/b/${id}/`)).status, 404, "nothing was published");
	await page(id);
	assert.equal((await fetch(`${base}/api/boards/${id}`)).status, 401, "votes are read back only by the agent");
});

test("only the board page and its webp images can be uploaded, under a UUID board id", async () => {
	assert.equal((await agent("/api/boards/short/index.html", { method: "PUT", body: "x" })).status, 404, "a guessable id is no key");
	assert.equal((await agent("/api/boards/dpklkV5UMDz5UunBZXKAY0Dm/index.html", { method: "PUT", body: "x" })).status, 404, "ids are UUIDs only");
	assert.equal((await owner("/b/dpklkV5UMDz5UunBZXKAY0Dm/")).status, 404);
	const id = uuid();
	assert.equal((await agent(`/api/boards/${id}/other.js`, { method: "PUT", body: "x" })).status, 404);
	assert.equal((await agent(`/api/boards/${id}/img/..%2Findex.html`, { method: "PUT", body: "x" })).status, 404);
});

test("votes, comments and «Готово» persist per board and come back to the agent", async () => {
	const id = uuid();
	const other = uuid();
	await page(id);
	await page(other);

	assert.equal((await owner(`/b/${id}/api/decisions/ui-a`, "PUT", { status: "yes", at: 2 })).status, 200);
	const { id: cid } = await (await owner(`/b/${id}/api/comments`, "POST", { item: "ui-a", text: "Темнее", at: 5 })).json();
	await owner(`/b/${id}/api/comments`, "POST", { item: "ui-a", text: "Раньше", at: 1 });
	await owner(`/b/${id}/api/state/done`, "PUT", { at: 9 });
	await owner(`/b/${id}/api/decisions/ui-b`, "PUT", { status: "no", at: 3 });
	assert.equal((await owner(`/b/${id}/api/decisions/ui-b`, "DELETE")).status, 200);

	const comments = await (await owner(`/b/${id}/api/comments`)).json();
	assert.deepEqual(comments.map((c) => c.data.text), ["Раньше", "Темнее"], "the board reads comments in time order");
	assert.deepEqual(await (await owner(`/b/${id}/api/decisions`)).json(), [{ id: "ui-a", data: { status: "yes", at: 2 } }]);

	const back = await (await agent(`/api/boards/${id}`)).json();
	assert.deepEqual(back.decisions, { "ui-a": { status: "yes", at: 2 } });
	assert.deepEqual(back.comments[cid], { item: "ui-a", text: "Темнее", at: 5 });
	assert.deepEqual(back.state, { done: { at: 9 } });
	assert.deepEqual(await (await agent(`/api/boards/${other}`)).json(), { decisions: {}, comments: {}, state: {} }, "boards do not share votes");
});

test("votes go only to published boards and known collections", async () => {
	assert.equal((await owner(`/b/${uuid()}/api/decisions/x`, "PUT", { status: "yes" })).status, 404, "no storage for an unknown id");
	const id = uuid();
	await page(id);
	assert.equal((await owner(`/b/${id}/api/passwords/x`, "PUT", {})).status, 404);
	assert.equal((await owner(`/b/${id}/api/comments`, "POST", "x".repeat(1_100_000))).status, 413);
	assert.equal((await owner(`/b/${id}/api/comments`, "POST")).status, 400, "a body that is not JSON");
});

test("publishing the page sets the board to expire after the retention period", async () => {
	const id = uuid();
	const before = Date.now();
	const { expires } = await (await page(id)).json();
	const days = (Date.parse(expires) - before) / 864e5;
	assert.ok(days > 89.99 && days < 90.01, `90 days by default, got ${days}`);
	const again = await (await page(id)).json();
	assert.ok(Date.parse(again.expires) >= Date.parse(expires), "a rebuild moves the date forward");
});

test("an expired board loses its page, images and votes", async () => {
	// 0.00003 days ≈ 2.6 s, so the board's alarm fires during the test.
	const short = await start({ RETENTION_DAYS: "0.00003" });
	const at = (await short.url).origin;
	const call = (p, method = "GET", body, auth) => fetch(`${at}${p}`, { method, body, headers: auth ? { authorization: `Bearer ${TOKEN}` } : { "content-type": "application/json" } });
	try {
		const id = uuid();
		await call(`/api/boards/${id}/img/a.webp`, "PUT", new Uint8Array([1]), true);
		await call(`/api/boards/${id}/index.html`, "PUT", "<!doctype html>", true);
		assert.equal((await call(`/b/${id}/api/decisions/x`, "PUT", JSON.stringify({ status: "yes" }))).status, 200);
		await new Promise((r) => setTimeout(r, 5000));
		assert.equal((await call(`/b/${id}/`)).status, 404, "the page is gone");
		assert.equal((await call(`/b/${id}/img/a.webp`)).status, 404, "its images are gone");
		assert.deepEqual(await (await call(`/api/boards/${id}`, "GET", undefined, true)).json(), { decisions: {}, comments: {}, state: {} }, "its votes are gone");
	} finally {
		await short.dispose();
	}
});
