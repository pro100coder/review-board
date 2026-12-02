// review-board on Cloudflare Workers: boards pushed from any project, served from R2, votes kept
// in one Durable Object per board (it runs one request at a time, so writes never interleave).
// Agent side, `Authorization: Bearer <API_TOKEN>`:
//   PUT /api/boards/<id>/index.html | img/<name>.webp   publish a built board (R2 <id>/<file>)
//   GET /api/boards/<id>                                the votes: {decisions, comments, state}
// Owner side, the board's random UUID in the link is the only key:
//   GET /b/<id>/, /b/<id>/img/<name>.webp
//   GET|POST /b/<id>/api/<collection>, PUT|DELETE /b/<id>/api/<collection>/<doc>  (server/shim.js)
// A board, its images and votes are deleted RETENTION_DAYS (90) after its page was last published.
import { DurableObject } from "cloudflare:workers";

const COLLECTIONS = ["decisions", "comments", "state"];
const MAX_BODY = 1_000_000;
const ID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const FILE = "index\\.html|img/[A-Za-z0-9_.-]+\\.webp";
const TYPES = { html: "text/html; charset=utf-8", webp: "image/webp" };

const json = (body, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "not found" }, 404);

export class Board extends DurableObject {
	async list(name) {
		const docs = [...(await this.ctx.storage.list({ prefix: `${name}/` }))].map(([k, data]) => ({ id: k.slice(name.length + 1), data }));
		return docs.sort((a, b) => (a.data.at ?? 0) - (b.data.at ?? 0));
	}
	put(name, doc, data) {
		return this.ctx.storage.put(`${name}/${doc}`, data);
	}
	remove(name, doc) {
		return this.ctx.storage.delete(`${name}/${doc}`);
	}
	// Each publish of the page restarts the countdown to the board's deletion.
	async keep(id, days) {
		const at = Date.now() + days * 864e5;
		await this.ctx.storage.put("meta/id", id);
		await this.ctx.storage.setAlarm(at);
		return new Date(at).toISOString();
	}
	async alarm() {
		const id = await this.ctx.storage.get("meta/id");
		for (let cursor, more = !!id; more; ) {
			const page = await this.env.BOARDS.list({ prefix: `${id}/`, cursor });
			if (page.objects.length) await this.env.BOARDS.delete(page.objects.map((o) => o.key));
			[cursor, more] = [page.cursor, page.truncated];
		}
		await this.ctx.storage.deleteAll();
	}
	async dump() {
		const out = Object.fromEntries(COLLECTIONS.map((c) => [c, {}]));
		for (const [k, data] of await this.ctx.storage.list()) {
			const [name, doc] = k.split(/\/(.*)/);
			if (out[name]) out[name][doc] = data;
		}
		return out;
	}
}

// Hashing first gives timingSafeEqual equal-length inputs whatever the header holds.
async function authorized(req, env) {
	if (!env.API_TOKEN) return false;
	const enc = new TextEncoder();
	const [a, b] = await Promise.all([req.headers.get("authorization") ?? "", `Bearer ${env.API_TOKEN}`].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
	return crypto.subtle.timingSafeEqual(a, b);
}

async function readJson(req) {
	const text = await req.text();
	if (text.length > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
	try {
		return JSON.parse(text);
	} catch {
		throw Object.assign(new Error("body is not JSON"), { status: 400 });
	}
}

const board = (env, id) => env.BOARD.get(env.BOARD.idFromName(id));

async function agentApi(req, env, path) {
	const m = path.match(new RegExp(`^/api/boards/(${ID})(?:/(${FILE}))?$`));
	if (!m) return notFound();
	if (!(await authorized(req, env))) return json({ error: "unauthorized" }, 401);
	const [, id, file] = m;
	if (req.method === "PUT" && file) {
		await env.BOARDS.put(`${id}/${file}`, req.body, { httpMetadata: { contentType: TYPES[file.split(".").pop()] } });
		if (file !== "index.html") return json({ ok: true });
		return json({ ok: true, expires: await board(env, id).keep(id, Number(env.RETENTION_DAYS ?? 90)) });
	}
	if (req.method === "GET" && !file) return json(await board(env, id).dump());
	return notFound();
}

async function ownerApi(req, env, path) {
	const m = path.match(new RegExp(`^/b/(${ID})/(.*)$`));
	if (!m) return notFound();
	const [, id, rest] = m;
	const file = rest || "index.html";
	if (req.method === "GET" && new RegExp(`^(?:${FILE})$`).test(file)) {
		const obj = await env.BOARDS.get(`${id}/${file}`);
		if (!obj) return notFound();
		return new Response(obj.body, {
			headers: { "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" },
		});
	}
	const api = rest.match(/^api\/([a-z]+)(?:\/([^/]+))?$/);
	if (!api || !COLLECTIONS.includes(api[1])) return notFound();
	// Only published boards get storage: random ids must not create objects.
	if (!(await env.BOARDS.head(`${id}/index.html`))) return notFound();
	const [, name, rawDoc] = api;
	const doc = rawDoc && decodeURIComponent(rawDoc);
	const stub = board(env, id);
	if (req.method === "GET" && !doc) return json(await stub.list(name));
	if (req.method === "POST" && !doc) {
		const data = await readJson(req);
		const cid = `c${Date.now().toString(36)}${crypto.randomUUID().slice(0, 4)}`;
		await stub.put(name, cid, data);
		return json({ id: cid });
	}
	if (req.method === "PUT" && doc) {
		await stub.put(name, doc, await readJson(req));
		return json({ id: doc });
	}
	if (req.method === "DELETE" && doc) {
		await stub.remove(name, doc);
		return json({ id: doc });
	}
	return notFound();
}

export default {
	async fetch(req, env) {
		const { pathname } = new URL(req.url);
		try {
			return await (pathname.startsWith("/api/") ? agentApi : ownerApi)(req, env, pathname);
		} catch (e) {
			return json({ error: e.message }, e.status ?? 500);
		}
	},
};
