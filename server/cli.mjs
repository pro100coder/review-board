// Board commands for bin/review-board. Prints one JSON result; exit 1 means the agent must fix something.
//   init <review_dir> <title> '<groups json>'   scaffold a board (refuses an existing one)
//   build <review_dir>                          validate, render and publish to the board server; errors
//                                               withhold the url; prints when the server deletes the board
//   decisions <review_dir>                      the owner's votes, comments and marks, read from the server
//   login                                       GitHub sign-in (device flow, no scopes) for live HTML cards;
//                                               saves the token into REVIEW_BOARD_ENV
// Env: REVIEW_BOARD_ROOT (review dirs must live under it), REVIEW_BOARD_URL (the board server, the public
// one by default), REVIEW_BOARD_TOKEN (optional: a server's admin token, which skips its public limits)
// and REVIEW_BOARD_GITHUB_TOKEN (from login; without it html cards go up as WebP shots).
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildBoard, getDecisions, htmlToImages, initBoard, inRoot, readJson } from "./board.mjs";

const PUBLIC_URL = "https://review-board.pro100coder.dev";
const USAGE = "usage: init <review_dir> <title> '<groups json>' | build|decisions <review_dir> | login";
const LOGIN_HINT = "HTML cards went up as screenshots. `! bin/review-board login` turns on live HTML.";

async function call(cfg, method, p, { body, auth, headers } = {}) {
	let r;
	try {
		r = await fetch(`${cfg.url}/api${p}`, { method, body, headers: { ...(auth && { authorization: `Bearer ${auth}` }), ...headers } });
	} catch (e) {
		throw new Error(`cannot reach the board server ${cfg.url} (REVIEW_BOARD_URL): ${e.cause?.message ?? e.message}`);
	}
	if (!r.ok) throw Object.assign(new Error(`board server ${method} /api${p}: ${r.status} ${await r.text()}`), { status: r.status });
	return r.json();
}
const boards = (cfg, method, p, opts) => call(cfg, method, `/boards${p}`, opts);

// board.json keeps the board's id (the link) and key (uploads and votes). The server makes both;
// boards from before keys, and boards the server deleted (expired), get a new pair.
async function newBoard(cfg, file, board) {
	let made;
	try {
		made = await boards(cfg, "POST", "", { auth: cfg.token });
	} catch (e) {
		if (e.status === 401) e.message += " (REVIEW_BOARD_TOKEN is not this server's admin token)";
		throw e;
	}
	Object.assign(board, { id: made.id, key: made.key });
	await writeFile(file, `${JSON.stringify(board, null, 2)}\n`);
	return board;
}

// HTML first, then images, the data last: the published page never points at files not uploaded yet,
// and a refused GitHub sign-in is known before anything else goes up.
async function upload(cfg, dir, { id, key }) {
	const out = path.join(dir, "out");
	const send = (sub, headers) => async (f) => boards(cfg, "PUT", `/${id}/${sub}/${f}`, { body: await readFile(path.join(out, sub, f)), auth: key, headers });
	const html = existsSync(path.join(out, "html")) ? await readdir(path.join(out, "html")) : [];
	await Promise.all(html.map(send("html", { "x-github-token": cfg.githubToken }))).catch((e) => {
		throw Object.assign(e, { html: true });
	});
	await Promise.all((await readdir(path.join(out, "img"))).map(send("img")));
	return boards(cfg, "PUT", `/${id}/board.json`, { body: await readFile(path.join(out, "board.json")), auth: key });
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

// Live HTML needs a GitHub sign-in the server accepts. Without one the review is never blocked:
// html cards go up as screenshots, and the hint tells the user how to turn live HTML on.
async function publishBoard(cfg, dir) {
	const shots = async (hint) => {
		await htmlToImages(dir);
		return { ...(await publish(cfg, dir)), hint };
	};
	if (!existsSync(path.join(dir, "out", "html"))) return publish(cfg, dir);
	if (!cfg.githubToken) return shots(LOGIN_HINT);
	try {
		return await publish(cfg, dir);
	} catch (e) {
		// Only the sign-in refusal: a 401 for a wrong board key is an error to report, not a fallback.
		if (!e.html || !(e.status === 501 || (e.status === 401 && /review-board login/.test(e.message)))) throw e;
		return shots(e.status === 501 ? `HTML cards went up as screenshots: ${cfg.url} has live HTML off.` : LOGIN_HINT);
	}
}

// GitHub's device flow with no scopes: the token proves who the user is and opens nothing else.
async function login(cfg, github, envFile) {
	if (!envFile) throw new Error("REVIEW_BOARD_ENV is not set: run login through bin/review-board");
	const { github_client_id: client_id } = await call(cfg, "GET", "/config");
	if (!client_id) throw new Error(`${cfg.url} has live HTML off (no GITHUB_CLIENT_ID): there is nothing to sign in to`);
	const post = async (p, form) => (await fetch(`${github}${p}`, { method: "POST", headers: { accept: "application/json" }, body: new URLSearchParams({ client_id, ...form }) })).json();
	const code = await post("/login/device/code", {});
	if (!code.device_code) throw new Error(`GitHub refused the sign-in: ${code.error_description ?? code.error}`);
	// stderr: stdout is the one JSON result.
	console.error(`Open ${code.verification_uri} and enter the code ${code.user_code}`);
	let wait = code.interval ?? 5;
	for (const end = Date.now() + code.expires_in * 1000; Date.now() < end; ) {
		await new Promise((r) => setTimeout(r, wait * 1000));
		const t = await post("/login/oauth/access_token", { device_code: code.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
		if (t.access_token) return saveToken(envFile, t.access_token);
		if (t.error === "slow_down") wait = t.interval ?? wait + 5;
		else if (t.error !== "authorization_pending") throw new Error(`GitHub sign-in failed: ${t.error_description ?? t.error}`);
	}
	throw new Error("the code expired before it was entered; run login again");
}

// bin/review-board sources the env file with sh, so only a token of plain characters goes in.
async function saveToken(envFile, token) {
	if (!/^[\w-]+$/.test(token)) throw new Error("GitHub sent a token in an unexpected format; nothing was saved");
	const kept = (existsSync(envFile) ? await readFile(envFile, "utf8") : "").replace(/^(export\s+)?REVIEW_BOARD_GITHUB_TOKEN=.*(\n|$)/gm, "");
	await mkdir(path.dirname(envFile), { recursive: true });
	await writeFile(envFile, `${kept}${kept && !kept.endsWith("\n") ? "\n" : ""}REVIEW_BOARD_GITHUB_TOKEN=${token}\n`, { mode: 0o600 });
	await chmod(envFile, 0o600);
	return { saved: envFile };
}

export async function run(
	[cmd, reviewDir, title, groups],
	{ root = process.env.REVIEW_BOARD_ROOT, url = process.env.REVIEW_BOARD_URL, token = process.env.REVIEW_BOARD_TOKEN, githubToken = process.env.REVIEW_BOARD_GITHUB_TOKEN, github = "https://github.com", envFile = process.env.REVIEW_BOARD_ENV } = {},
) {
	const ok = (out) => ({ code: 0, out });
	const cfg = { url: (url || PUBLIC_URL).replace(/\/+$/, ""), token, githubToken };
	try {
		if (cmd === "login") return ok(await login(cfg, github, envFile));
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
			const { board, expires, hint } = await publishBoard(cfg, dir);
			return ok({ url: `${cfg.url}/b/${board.id}/`, expires, ...r, ...(hint && { hint }) });
		}
		if (cmd !== "decisions") throw new Error(USAGE);
		const { id, key } = await readJson(path.join(dir, "board.json"));
		if (!key) throw new Error("board not built yet: run build");
		return ok(await getDecisions(dir, await boards(cfg, "GET", `/${id}`, { auth: key })));
	} catch (e) {
		return { code: 1, out: { error: e.message } };
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const { code, out } = await run(process.argv.slice(2));
	console.log(JSON.stringify(out, null, 1));
	process.exitCode = code;
}
