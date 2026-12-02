// Board commands for bin/review-board. Prints one JSON result; exit 1 means the agent must fix something.
//   init <review_dir> <title> '<groups json>'   scaffold a board (refuses an existing one)
//   build <review_dir>                          validate, render and publish to the board server; errors
//                                               withhold the url; prints when the server deletes the board
//   decisions <review_dir>                      the owner's votes, comments and marks, read from the server
// Env: REVIEW_BOARD_ROOT (review dirs must live under it), REVIEW_BOARD_URL (the board server, the public
// one by default) and REVIEW_BOARD_TOKEN (optional: a server's admin token, which skips its public limits).
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildBoard, getDecisions, initBoard, inRoot } from "./board.mjs";

export const PUBLIC_URL = "https://review-board.pro100coder.dev";
const USAGE = "usage: init <review_dir> <title> '<groups json>' | build|decisions <review_dir>";

async function call(cfg, method, p, { body, auth } = {}) {
	let r;
	try {
		r = await fetch(`${cfg.url}/api/boards${p}`, { method, body, headers: auth ? { authorization: `Bearer ${auth}` } : {} });
	} catch (e) {
		throw new Error(`cannot reach the board server ${cfg.url} (REVIEW_BOARD_URL): ${e.cause?.message ?? e.message}`);
	}
	if (!r.ok) throw Object.assign(new Error(`board server ${method} /api/boards${p}: ${r.status} ${await r.text()}`), { status: r.status });
	return r.json();
}

// board.json keeps the board's id (the link) and key (uploads and votes). The server makes both;
// boards from before keys, and boards the server deleted (expired), get a new pair.
async function newBoard(cfg, file, board) {
	let made;
	try {
		made = await call(cfg, "POST", "", { auth: cfg.token });
	} catch (e) {
		if (e.status === 401) e.message += " (REVIEW_BOARD_TOKEN is not this server's admin token)";
		throw e;
	}
	Object.assign(board, { id: made.id, key: made.key });
	await writeFile(file, `${JSON.stringify(board, null, 2)}\n`);
	return board;
}

// Images first, the data last: the published page never points at images not uploaded yet.
async function upload(cfg, dir, { id, key }) {
	const out = path.join(dir, "out");
	for (const f of await readdir(path.join(out, "img"))) await call(cfg, "PUT", `/${id}/img/${f}`, { body: await readFile(path.join(out, "img", f)), auth: key });
	return call(cfg, "PUT", `/${id}/board.json`, { body: await readFile(path.join(out, "board.json")), auth: key });
}

async function publish(cfg, dir) {
	const file = path.join(dir, "board.json");
	const board = JSON.parse(await readFile(file, "utf8"));
	if (!board.key) return { board, ...(await upload(cfg, dir, await newBoard(cfg, file, board))) };
	try {
		return { board, ...(await upload(cfg, dir, board)) };
	} catch (e) {
		if (e.status !== 404) throw e;
		return { board, ...(await upload(cfg, dir, await newBoard(cfg, file, board))) };
	}
}

export async function run([cmd, reviewDir, title, groups], { root = process.env.REVIEW_BOARD_ROOT, url = process.env.REVIEW_BOARD_URL, token = process.env.REVIEW_BOARD_TOKEN } = {}) {
	const ok = (out) => ({ code: 0, out });
	const cfg = { url: (url || PUBLIC_URL).replace(/\/+$/, ""), token };
	try {
		if (!reviewDir || (cmd === "init" && !(title && groups))) throw new Error(USAGE);
		const dir = path.resolve(reviewDir);
		if (!inRoot(root, dir)) throw new Error(`review_dir must be an absolute path under ${root} (the project the command runs in)`);
		if (cmd === "init") {
			const g = JSON.parse(groups);
			await initBoard(dir, title, g);
			return ok({ review_dir: dir, groups: Object.keys(g) });
		}
		if (cmd === "build") {
			const r = await buildBoard(dir);
			if (r.errors.length) return { code: 1, out: r };
			const { board, expires } = await publish(cfg, dir);
			return ok({ url: `${cfg.url}/b/${board.id}/`, expires, ...r });
		}
		if (cmd !== "decisions") throw new Error(USAGE);
		const { id, key } = JSON.parse(await readFile(path.join(dir, "board.json"), "utf8"));
		if (!key) throw new Error("board not built yet: run build");
		return ok(await getDecisions(dir, await call(cfg, "GET", `/${id}`, { auth: key })));
	} catch (e) {
		return { code: 1, out: { error: e.message } };
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const { code, out } = await run(process.argv.slice(2));
	console.log(JSON.stringify(out, null, 1));
	process.exitCode = code;
}
