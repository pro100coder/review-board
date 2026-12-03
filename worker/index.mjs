// review-board on Cloudflare Workers: a board service anyone's plugin can publish to. The page is
// rendered here from the board's JSON and its WebP images, so no uploaded HTML is ever served.
// Agent side:
//   POST /api/boards                                  a new board → {id, key, expires}. Limited to
//                                                     CREATE_LIMIT_PER_HOUR per IP; `Bearer <API_TOKEN>`
//                                                     skips the limit. PUBLIC_UPLOADS=false: API_TOKEN only
//   PUT  /api/boards/<id>/img/<name>.webp   Bearer <key>   an image (BOARD_MAX_IMAGES, BOARD_MAX_MB)
//   PUT  /api/boards/<id>/board.json        Bearer <key>   the board's data; publishes it → {expires}
//   GET  /api/boards/<id>                   Bearer <key>   the votes: {decisions, comments, state}
//   DELETE /api/boards/<id>                 Bearer <key>   delete the board now
// Admin, `Bearer <API_TOKEN>`:
//   DELETE /api/admin/boards/<id>                     delete a board now (an abuse report)
//   PUT|DELETE /api/admin/bans/<ip>                   stop or allow board uploads from an address
// Owner side, the board's random UUID in the link is the only key:
//   GET /b/<id>/, /b/<id>/img/<name>.webp
//   GET|POST /b/<id>/api/<collection>, PUT|DELETE /b/<id>/api/<collection>/<doc>  (server/shim.js)
// A board, its images and votes are deleted RETENTION_DAYS (90) after its last publish.
import { DurableObject } from "cloudflare:workers";
import TEMPLATE from "../server/board.template.html";
import { renderBoard } from "../server/render.mjs";
import SHIM from "../server/shim.js";

const COLLECTIONS = ["decisions", "comments", "state"];
const MAX_BODY = 1_000_000;
const ID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const IMG = "img/[A-Za-z0-9_.-]+\\.webp";
const KEY = /^[a-z0-9-]{1,100}$/;
const IMG_RE = new RegExp(`^${IMG}$`);
const AGENT_PATH = new RegExp(`^/api/boards/(${ID})(?:/(${IMG}|board\\.json))?$`);
const ADMIN_BOARD_PATH = new RegExp(`^/api/admin/boards/(${ID})$`);
const OWNER_PATH = new RegExp(`^/b/(${ID})/(.*)$`);

const json = (body, status = 200) => Response.json(body, { status });
const fail = (status, error) => Object.assign(new Error(error), { status });
const notFound = () => json({ error: "not found" }, 404);
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const digest = (s) => crypto.subtle.digest("SHA-256", enc.encode(s));
const sha256 = async (s) => hex(await digest(s));
const bearer = (req) => req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
const days = (env) => Number(env.RETENTION_DAYS ?? 90);

// One per board: its key (as a hash), image sizes and votes. It runs one request at a time, so
// writes never interleave and the image budget cannot be overrun by parallel uploads.
export class Board extends DurableObject {
	async create(id, keyHash, days) {
		await this.ctx.storage.put({ "meta/id": id, "meta/key": keyHash });
		return this.keep(days);
	}
	// 404 for a board that does not exist (never made, expired or deleted), 401 for a wrong key.
	async auth(keyHash) {
		const stored = await this.ctx.storage.get("meta/key");
		return !stored ? 404 : stored === keyHash ? 200 : 401;
	}
	async addImage(name, size, maxBytes, maxCount) {
		const sizes = await this.ctx.storage.list({ prefix: "meta/img/" });
		sizes.delete(`meta/img/${name}`);
		if (sizes.size + 1 > maxCount) return `a board holds at most ${maxCount} images`;
		if ([...sizes.values()].reduce((a, b) => a + b, size) > maxBytes) return `a board holds at most ${maxBytes / 2 ** 20} MB of images`;
		await this.ctx.storage.put(`meta/img/${name}`, size);
		return null;
	}
	list(name) {
		return this.ctx.storage.list({ prefix: `${name}/` }).then((m) =>
			[...m].map(([k, data]) => ({ id: k.slice(name.length + 1), data })).sort((a, b) => (a.data.at ?? 0) - (b.data.at ?? 0)),
		);
	}
	put(name, doc, data) {
		return this.ctx.storage.put(`${name}/${doc}`, data);
	}
	remove(name, doc) {
		return this.ctx.storage.delete(`${name}/${doc}`);
	}
	// Each publish restarts the countdown to the board's deletion.
	async keep(days) {
		const at = Date.now() + days * 864e5;
		await this.ctx.storage.setAlarm(at);
		return new Date(at).toISOString();
	}
	alarm() {
		return this.purge();
	}
	async purge() {
		const id = await this.ctx.storage.get("meta/id");
		await this.ctx.storage.deleteAlarm();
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

// One per client address: its board creations in the last hour, and whether it is banned.
export class Limiter extends DurableObject {
	async banned() {
		return !!(await this.ctx.storage.get("banned"));
	}
	async ban(on) {
		await (on ? this.ctx.storage.put("banned", true) : this.ctx.storage.delete("banned"));
	}
	async hit(limit) {
		const now = Date.now();
		const hits = ((await this.ctx.storage.get("hits")) ?? []).filter((t) => t > now - 36e5);
		if (hits.length >= limit) return false;
		await this.ctx.storage.put("hits", [...hits, now]);
		return true;
	}
}

// Hashing first gives timingSafeEqual equal-length inputs whatever the header holds.
async function isAdmin(req, env) {
	if (!env.API_TOKEN) return false;
	const [a, b] = await Promise.all([bearer(req), env.API_TOKEN].map(digest));
	return crypto.subtle.timingSafeEqual(a, b);
}

async function readJson(req) {
	const text = await req.text();
	if (text.length > MAX_BODY) throw fail(413, "body too large");
	try {
		return JSON.parse(text);
	} catch {
		throw fail(400, "body is not JSON");
	}
}

// The board data is the only uploaded thing the page reads. Everything is checked to the type the
// template expects (numbers end up in style attributes) and unknown fields are dropped.
function cleanBoard(d) {
	const text = (v, max, name, optional) => {
		if (optional && v == null) return undefined;
		if (typeof v !== "string" || v.length > max) throw fail(400, `${name}: expected text up to ${max} characters`);
		return v;
	};
	const num = (v, name) => {
		if (typeof v !== "number" || !(v > 0 && v <= 1e6)) throw fail(400, `${name}: expected a positive number`);
		return v;
	};
	const img = (v, name) => {
		if (typeof v !== "string" || !IMG_RE.test(v)) throw fail(400, `${name}: expected img/<name>.webp`);
		return v;
	};
	const key = (v, name) => {
		if (typeof v !== "string" || !KEY.test(v)) throw fail(400, `${name}: expected a-z, 0-9, - (up to 100 characters)`);
		return v;
	};
	if (!d || typeof d !== "object" || Array.isArray(d)) throw fail(400, "board: expected an object");
	const entries = d.groups && typeof d.groups === "object" && !Array.isArray(d.groups) ? Object.entries(d.groups) : [];
	if (!entries.length || entries.length > 100) throw fail(400, "groups: expected 1–100 groups");
	const groups = Object.fromEntries(entries.map(([k, v]) => [key(k, `group ${k}`), text(v, 200, `group ${k}`)]));
	if (!Array.isArray(d.items) || d.items.length > 1000) throw fail(400, "items: expected up to 1000 items");
	const items = d.items.map((it, i) => {
		const id = key(it?.id, `item ${i}: id`);
		if (!Object.hasOwn(groups, it.group)) throw fail(400, `${id}: group ${it.group} is not in groups`);
		const out = { id, group: it.group, kind: it.kind };
		for (const [f, max] of [["element", 500], ["problem", 5000], ["change", 5000], ["page", 200], ["route", 500], ["severity", 20], ["viewport", 50], ["proto", 500]])
			out[f] = text(it[f], max, `${id}: ${f}`, true);
		if (it.kind === "image") {
			for (const f of ["before", "after"]) out[f] = img(it[f], `${id}: ${f}`);
			for (const f of ["bw", "bh", "aw", "ah", "scale"]) out[f] = num(it[f], `${id}: ${f}`);
		} else if (it.kind === "text") {
			for (const f of ["before", "after"]) out[f] = text(it[f], 20000, `${id}: ${f}`);
		} else throw fail(400, `${id}: kind must be image or text`);
		return out;
	});
	return { title: text(d.title, 300, "title"), lead: text(d.lead ?? "", 2000, "lead"), groups, items };
}

const board = (env, id) => env.BOARD.get(env.BOARD.idFromName(id));
const limiter = (env, ip) => env.LIMITER.get(env.LIMITER.idFromName(ip));
const clientIp = (req) => req.headers.get("cf-connecting-ip") ?? "unknown";
const blocked = () => json({ error: "uploads from this address are blocked" }, 403);

async function createBoard(req, env) {
	if (!(await isAdmin(req, env))) {
		// A token that is sent is meant as admin: say it is wrong instead of quietly applying limits.
		if (bearer(req)) return json({ error: "wrong admin token" }, 401);
		if (env.PUBLIC_UPLOADS === "false") return json({ error: "public uploads are off on this server; publish to your own (SELF-HOSTING.md)" }, 403);
		const ip = limiter(env, clientIp(req));
		if (await ip.banned()) return blocked();
		const limit = Number(env.CREATE_LIMIT_PER_HOUR ?? 20);
		if (!(await ip.hit(limit))) return json({ error: `at most ${limit} boards per hour from one address` }, 429);
	}
	const id = crypto.randomUUID();
	const key = hex(crypto.getRandomValues(new Uint8Array(32)));
	return json({ id, key, expires: await board(env, id).create(id, await sha256(key), days(env)) });
}

async function agentApi(req, env, path) {
	if (path === "/api/boards" && req.method === "POST") return createBoard(req, env);
	const m = path.match(AGENT_PATH);
	if (!m) return notFound();
	const [, id, file] = m;
	const stub = board(env, id);
	const status = await stub.auth(await sha256(bearer(req)));
	if (status !== 200) return status === 404 ? notFound() : json({ error: "wrong board key" }, 401);
	if (req.method === "GET" && !file) return json(await stub.dump());
	if (req.method === "DELETE" && !file) {
		await stub.purge();
		return json({ ok: true });
	}
	if (req.method !== "PUT" || !file) return notFound();
	if (await limiter(env, clientIp(req)).banned()) return blocked();
	if (file === "board.json") {
		const doc = cleanBoard(await readJson(req));
		const expires = await stub.keep(days(env));
		// The page lists it in Past reviews, so the owner knows until when the board stays.
		await env.BOARDS.put(`${id}/board.json`, JSON.stringify({ ...doc, expires }));
		return json({ ok: true, expires });
	}
	const maxBytes = Number(env.BOARD_MAX_MB ?? 25) * 2 ** 20;
	if (Number(req.headers.get("content-length") ?? 0) > maxBytes) return json({ error: "image too large" }, 413);
	const bytes = new Uint8Array(await req.arrayBuffer());
	const tag = (from, to) => new TextDecoder().decode(bytes.subarray(from, to));
	if (tag(0, 4) !== "RIFF" || tag(8, 12) !== "WEBP") return json({ error: "images must be WebP" }, 415);
	const over = await stub.addImage(file.slice(4), bytes.length, maxBytes, Number(env.BOARD_MAX_IMAGES ?? 200));
	if (over) return json({ error: over }, 413);
	await env.BOARDS.put(`${id}/${file}`, bytes, { httpMetadata: { contentType: "image/webp" } });
	return json({ ok: true });
}

async function adminApi(req, env, path) {
	if (!(await isAdmin(req, env))) return json({ error: "unauthorized" }, 401);
	const del = path.match(ADMIN_BOARD_PATH);
	if (del && req.method === "DELETE") {
		await board(env, del[1]).purge();
		return json({ ok: true });
	}
	const ban = path.match(/^\/api\/admin\/bans\/([0-9a-fA-F.:]{2,45})$/);
	if (ban && ["PUT", "DELETE"].includes(req.method)) {
		await limiter(env, ban[1]).ban(req.method === "PUT");
		return json({ ok: true });
	}
	return notFound();
}

const PRIVATE = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" };

async function page(env, id) {
	const obj = await env.BOARDS.get(`${id}/board.json`);
	if (!obj) return notFound();
	const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
	const tag = `<script nonce="${nonce}">`;
	// The nonce goes into the template before the data, so text in the data never gets one.
	const html = renderBoard(TEMPLATE.replaceAll("<script>", tag), await obj.json(), `${tag}${SHIM}</script>`);
	const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
	return new Response(html, { headers: { ...PRIVATE, "content-type": "text/html; charset=utf-8", "content-security-policy": csp } });
}

async function ownerApi(req, env, path) {
	const m = path.match(OWNER_PATH);
	if (!m) return notFound();
	const [, id, rest] = m;
	if (req.method === "GET" && !rest) return page(env, id);
	if (req.method === "GET" && IMG_RE.test(rest)) {
		const obj = await env.BOARDS.get(`${id}/${rest}`);
		return obj ? new Response(obj.body, { headers: { ...PRIVATE, "content-type": "image/webp" } }) : notFound();
	}
	const api = rest.match(/^api\/([a-z]+)(?:\/([^/]+))?$/);
	if (!api || !COLLECTIONS.includes(api[1])) return notFound();
	// Only published boards get votes: random ids must not create storage.
	if (!(await env.BOARDS.head(`${id}/board.json`))) return notFound();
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
			if (pathname.startsWith("/api/admin/")) return await adminApi(req, env, pathname);
			return await (pathname.startsWith("/api/") ? agentApi : ownerApi)(req, env, pathname);
		} catch (e) {
			return json({ error: e.message }, e.status ?? 500);
		}
	},
};
