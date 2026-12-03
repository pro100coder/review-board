// The store shim the Worker injects into served boards, run against a fake board service.
// The board reads its own state right after a write (a decision moves on to the next card only
// once it is recorded), so a write must not resolve before the listeners have seen it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const src = await readFile(new URL("./shim.js", import.meta.url), "utf8");

// A board service holding one collection in memory; GET answers only after a delay, like the network.
const load = () => {
	const docs = new Map();
	const fetch = async (url, { method = "GET", body } = {}) => {
		const id = url.split("/")[2];
		if (method === "PUT") docs.set(decodeURIComponent(id), JSON.parse(body));
		if (method === "DELETE") docs.delete(decodeURIComponent(id));
		if (method === "GET") await new Promise((r) => setTimeout(r, 20));
		const out = method === "GET" ? [...docs].map(([id, data]) => ({ id, data })) : { ok: true };
		return { ok: true, json: async () => out };
	};
	const window = {};
	new Function("window", "fetch", src)(window, fetch);
	return window.claude.use("db");
};

test("a decision is in the listeners' state once its write resolves", async () => {
	const db = await load();
	let seen = {};
	db.collection("decisions").onSnapshot((s) => (seen = Object.fromEntries(s.docs.map((d) => [d.id, d.data().status]))));
	await db.collection("decisions").doc("ui-a").set({ status: "yes" });
	assert.deepEqual(seen, { "ui-a": "yes" });
	await db.collection("decisions").doc("ui-a").delete();
	assert.deepEqual(seen, {});
});
