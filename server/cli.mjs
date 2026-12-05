// Board commands for bin/review-board. Prints one JSON result; exit 1 means the agent must fix something.
//   init <review_dir> <title> '<groups json>'   scaffold a board (refuses an existing one)
//   build <review_dir>                          validate, render and publish to the board server; errors
//                                               withhold the url; prints when the server deletes the board
//   decisions <review_dir>                      the owner's votes, comments and marks, read from the server
// Env: REVIEW_BOARD_ROOT (review dirs must live under it), REVIEW_BOARD_URL (the board server, the public
// one by default) and REVIEW_BOARD_TOKEN (optional: the token from the server's /auth/ page, which makes
// boards private and allows live prototypes, or a server's admin token, which also skips its limits).
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildBoard, getDecisions, initBoard, inRoot, readJson } from "./board.mjs";

const PUBLIC_URL = "https://review-board.pro100coder.dev";
const USAGE = "usage: init <review_dir> <title> '<groups json>' | build|decisions <review_dir>";

async function call(cfg, method, p, { body, auth } = {}) {
	let r;
	try {
		// Uploads carry the token too: it adopts a board made without one (needed for live prototypes).
		const claim = method === "PUT" && cfg.token ? { "x-review-board-token": cfg.token } : {};
		r = await fetch(`${cfg.url}/api/boards${p}`, { method, body, headers: { ...claim, ...(auth && { authorization: `Bearer ${auth}` }) } });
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

// Files first, the data last: the published page never points at files not uploaded yet.
async function upload(cfg, dir, { id, key }) {
	const out = path.join(dir, "out");
	const send = (sub) => async (f) => call(cfg, "PUT", `/${id}/${sub}/${f}`, { body: await readFile(path.join(out, sub, f)), auth: key });
	await Promise.all((await readdir(path.join(out, "img"))).map(send("img")));
	// The images just went in, so the board exists: a 404 here is a server without proto/ routes, and
	// must not read as an expired board (that would make a new board on every build).
	await Promise.all((await readdir(path.join(out, "proto"))).map(send("proto"))).catch((e) => {
		if (e.status === 404) throw new Error(`the board server ${cfg.url} does not take live prototypes: update it (SELF-HOSTING.md) or remove live from the manifest`);
		throw e;
	});
	return call(cfg, "PUT", `/${id}/board.json`, { body: await readFile(path.join(out, "board.json")), auth: key });
}

async function publish(cfg, dir) {
	const file = path.join(dir, "board.json");
	const board = await readJson(file);
	try {
		if (board.key) return { board, ...(await upload(cfg, dir, board)) };
	} catch (e) {
		if (e.status !== 404) throw e;
	}
	return { board, ...(await upload(cfg, dir, await newBoard(cfg, file, board))) };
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
			// Checked here, before a board is made: the server refuses prototypes on anonymous boards.
			if (!cfg.token && (await readdir(path.join(dir, "out", "proto"))).length)
				throw new Error(`live prototypes need you signed in: open ${cfg.url}/auth/, sign in with GitHub and put the token into ~/.config/review-board/env as REVIEW_BOARD_TOKEN`);
			const { board, expires, private: closed = false } = await publish(cfg, dir);
			return ok({ url: `${cfg.url}/b/${board.id}/`, expires, private: closed, ...r });
		}
		if (cmd !== "decisions") throw new Error(USAGE);
		const { id, key } = await readJson(path.join(dir, "board.json"));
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
