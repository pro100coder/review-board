// Board commands for bin/review-board. Prints one JSON result; exit 1 means the agent must fix something.
//   init <review_dir> <title> '<groups json>'   scaffold a board (refuses an existing one)
//   build <review_dir>                          validate, render and publish to the Worker; errors withhold the url;
//                                               prints when the Worker deletes the board (90 days after the last build)
//   decisions <review_dir>                      the owner's votes, comments and marks, read from the Worker
// Env: REVIEW_BOARD_ROOT (review dirs must live under it), REVIEW_BOARD_URL and REVIEW_BOARD_TOKEN
// (the Worker in ../worker and its API_TOKEN secret).
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildBoard, getDecisions, initBoard, inRoot } from "./board.mjs";

const USAGE = "usage: init <review_dir> <title> '<groups json>' | build|decisions <review_dir>";
const SHIM = await readFile(new URL("./shim.js", import.meta.url), "utf8");

// The board id is the key to its link and votes: a random UUID, kept in board.json, the same on
// every rebuild. Ids from before UUIDs are refused by the Worker, so they are replaced.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function boardId(dir, create) {
	const file = path.join(dir, "board.json");
	const board = JSON.parse(await readFile(file, "utf8"));
	if (UUID.test(board.id ?? "") || !create) return board.id;
	board.id = randomUUID();
	await writeFile(file, `${JSON.stringify(board, null, 2)}\n`);
	return board.id;
}

async function call(cfg, method, p, body) {
	const r = await fetch(`${cfg.url}/api/boards/${p}`, { method, body, headers: { authorization: `Bearer ${cfg.token}` } });
	if (!r.ok) throw new Error(`review-board Worker ${method} ${p}: ${r.status} ${await r.text()}`);
	return r.json();
}

// Images first, the page last: the published page never points at images not uploaded yet.
async function publish(cfg, id, dir) {
	const out = path.join(dir, "out");
	const imgs = await readdir(path.join(out, "img"));
	await Promise.all(imgs.map(async (f) => call(cfg, "PUT", `${id}/img/${f}`, await readFile(path.join(out, "img", f)))));
	const html = (await readFile(path.join(out, "index.html"), "utf8")).replace("</head>", () => `<script>${SHIM}</script></head>`);
	return call(cfg, "PUT", `${id}/index.html`, html);
}

export async function run([cmd, reviewDir, title, groups], { root = process.env.REVIEW_BOARD_ROOT, url = process.env.REVIEW_BOARD_URL, token = process.env.REVIEW_BOARD_TOKEN } = {}) {
	const ok = (out) => ({ code: 0, out });
	const cfg = { url: url?.replace(/\/+$/, ""), token };
	try {
		if (!reviewDir || (cmd === "init" && !(title && groups))) throw new Error(USAGE);
		const dir = path.resolve(reviewDir);
		if (!inRoot(root, dir)) throw new Error(`review_dir must be an absolute path under ${root}`);
		if (cmd === "init") {
			const g = JSON.parse(groups);
			await initBoard(dir, title, g);
			return ok({ review_dir: dir, groups: Object.keys(g) });
		}
		if (!["build", "decisions"].includes(cmd)) throw new Error(USAGE);
		if (!cfg.url || !cfg.token) throw new Error("set REVIEW_BOARD_URL and REVIEW_BOARD_TOKEN in ~/.config/review-board/env (plugin README, «Cloudflare»)");
		if (cmd === "build") {
			const r = await buildBoard(dir);
			if (r.errors.length) return { code: 1, out: r };
			const id = await boardId(dir, true);
			const { expires } = await publish(cfg, id, dir);
			return ok({ url: `${cfg.url}/b/${id}/`, expires, ...r });
		}
		const id = await boardId(dir, false);
		if (!id) throw new Error("board not built yet: run build");
		return ok(await getDecisions(dir, await call(cfg, "GET", id)));
	} catch (e) {
		return { code: 1, out: { error: e.message } };
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const { code, out } = await run(process.argv.slice(2));
	console.log(JSON.stringify(out, null, 1));
	process.exitCode = code;
}
