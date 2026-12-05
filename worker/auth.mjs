// GitHub sign-in for the board server (docs/adr/0008-github-sign-in-private-boards-live-prototypes.md).
// Only the GitHub account id and login are kept. The browser gets a session cookie; the CLI gets a
// token from the account page. Both are "<github id>_<random>", so the account they belong to is in
// the value and no index of tokens is needed; the account keeps only their hashes.
//   GET  /auth/            the account page: sign in, make a CLI token, sign out
//   GET  /auth/login       → GitHub; ?next=/b/<id>/ comes back to that board
//   GET  /auth/callback    GitHub's redirect: the session cookie
//   POST /auth/token       a new CLI token; the old one stops working
//   POST /auth/logout
// Off (404) unless GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are set.
import { DurableObject } from "cloudflare:workers";

const SESSION_DAYS = 30;
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// One per GitHub account: its login, the hash of its CLI token, its sessions and whether it is banned.
export class Account extends DurableObject {
	async signIn(login, sessionHash, until) {
		await this.ctx.storage.put({ login, [`s/${sessionHash}`]: until });
	}
	async session(hash) {
		const until = await this.ctx.storage.get(`s/${hash}`);
		if (!until || until < Date.now() || (await this.ctx.storage.get("banned"))) return null;
		return this.ctx.storage.get("login");
	}
	signOut(hash) {
		return this.ctx.storage.delete(`s/${hash}`);
	}
	setToken(hash) {
		return this.ctx.storage.put("token", hash);
	}
	// "ok", "banned" or "wrong".
	async token(hash) {
		const [stored, banned] = await Promise.all([this.ctx.storage.get("token"), this.ctx.storage.get("banned")]);
		return !stored || stored !== hash ? "wrong" : banned ? "banned" : "ok";
	}
	async login() {
		return this.ctx.storage.get("login");
	}
	banned() {
		return this.ctx.storage.get("banned").then(Boolean);
	}
	async ban(on) {
		await (on ? this.ctx.storage.put("banned", true) : this.ctx.storage.delete("banned"));
	}
}

export const account = (env, ghId) => env.ACCOUNT.get(env.ACCOUNT.idFromName(`gh:${ghId}`));
export const signInOn = (env) => !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
const split = (v) => v?.match(/^(\d{1,20})_([0-9a-f]{64})$/)?.slice(1);
const cookie = (req, name) => req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];

// The signed-in GitHub account of a request: {id, login}, or null.
export async function viewer(req, env) {
	const [id, secret] = split(cookie(req, "rb_session")) ?? [];
	if (!id || !signInOn(env)) return null;
	const login = await account(env, id).session(await sha256(secret));
	return login ? { id, login } : null;
}

// A CLI token: {owner: "gh:<id>"}, {status, error} when it is wrong or banned, or null when it is
// not a user token at all.
export async function tokenOwner(env, value) {
	if (!value?.startsWith("rbu_")) return null;
	const [id, secret] = split(value.slice(4)) ?? [];
	const r = id ? await account(env, id).token(await sha256(secret)) : "wrong";
	if (r === "ok") return { owner: `gh:${id}`, login: await account(env, id).login() };
	return r === "banned" ? { status: 403, error: "this account is banned on this server" } : { status: 401, error: "wrong token (REVIEW_BOARD_TOKEN): make a new one at /auth/" };
}

// POSTs that change an account come only from this server's own pages: a Lax cookie already stays
// home on cross-site POSTs, this also refuses same-site ones from other hosts.
export const sameOrigin = (req) => req.headers.get("origin") === new URL(req.url).origin;

const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "content-type": "text/html; charset=utf-8", "content-security-policy": CSP };
export function htmlPage(title, body, status = 200, headers = {}) {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#1f2328}a,button{font:inherit}button,.b{display:inline-block;padding:6px 14px;border:1px solid #d0d7de;border-radius:6px;background:#f6f8fa;color:#1f2328;text-decoration:none;cursor:pointer}code{display:block;padding:10px;background:#f6f8fa;border-radius:6px;overflow-wrap:anywhere}form{display:inline}@media(prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}button,.b,code{background:#161b22;color:#e6edf3;border-color:#30363d}}</style></head>
<body><h1>${esc(title)}</h1>${body}</body></html>`;
	return new Response(html, { status, headers: { ...HEADERS, ...headers } });
}

const sessionCookie = (req, value, maxAge) =>
	`rb_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;
// Only back to a board or the account page: never an open redirect.
const safeNext = (n) => (/^\/(b\/[0-9a-f-]{36}\/|auth\/)$/.test(n ?? "") ? n : "/auth/");
const signInLink = (next = "/auth/") => `<a class="b" href="/auth/login?next=${encodeURIComponent(next)}">Sign in with GitHub</a>`;

// The page a private board shows to anyone but its owner.
export function closedBoard(id, who) {
	return htmlPage(
		"This board is private",
		who
			? `<p>You are signed in as <b>${esc(who.login)}</b>. Only the GitHub account that made this board can open it.</p>`
			: `<p>Only the GitHub account that made this board can open it.</p><p>${signInLink(`/b/${id}/`)}</p>`,
		403,
	);
}

export async function authApi(req, env, path) {
	if (!signInOn(env)) return htmlPage("Sign-in is off", "<p>This board server has no GitHub sign-in. Its admin token (REVIEW_BOARD_TOKEN) is what unlocks live prototypes here.</p>", 404);
	const url = new URL(req.url);
	const gh = env.GITHUB_URL ?? "https://github.com";
	if (path === "/auth/login" && req.method === "GET") {
		const state = random();
		const to = new URL("/login/oauth/authorize", gh);
		to.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: `${url.origin}/auth/callback`, state }).toString();
		const next = safeNext(url.searchParams.get("next"));
		return new Response(null, { status: 302, headers: { location: to.href, "set-cookie": `rb_state=${state}.${encodeURIComponent(next)}; Path=/auth/; HttpOnly; SameSite=Lax; Max-Age=600` } });
	}
	if (path === "/auth/callback" && req.method === "GET") {
		const [state, next] = (cookie(req, "rb_state") ?? "").split(".");
		if (!state || state !== url.searchParams.get("state")) return htmlPage("Sign-in failed", `<p>The sign-in link expired. ${signInLink()}</p>`, 400);
		const user = await githubUser(env, gh, url.searchParams.get("code"));
		if (!user) return htmlPage("Sign-in failed", `<p>GitHub did not confirm the sign-in. ${signInLink()}</p>`, 502);
		const acc = account(env, user.id);
		if (await acc.banned()) return htmlPage("Account banned", "<p>This account is banned on this board server.</p>", 403);
		const secret = random();
		await acc.signIn(user.login, await sha256(secret), Date.now() + SESSION_DAYS * 864e5);
		const headers = new Headers({ location: safeNext(decodeURIComponent(next ?? "")) });
		headers.append("set-cookie", sessionCookie(req, `${user.id}_${secret}`, SESSION_DAYS * 86400));
		headers.append("set-cookie", "rb_state=; Path=/auth/; Max-Age=0");
		return new Response(null, { status: 302, headers });
	}
	const who = await viewer(req, env);
	if (path === "/auth/" && req.method === "GET") {
		if (!who) return htmlPage("review-board", `<p>Sign in to keep your boards private and to publish live prototypes.</p><p>${signInLink()}</p>`);
		return htmlPage(
			"review-board",
			`<p>Signed in as <b>${esc(who.login)}</b>. Boards you publish with your token are private: only this account opens them.</p>
<p><form method="post" action="/auth/token"><button>Make a CLI token</button></form> A new token replaces the old one.</p>
<p><form method="post" action="/auth/logout"><button>Sign out</button></form></p>`,
		);
	}
	if (req.method !== "POST" || !["/auth/token", "/auth/logout"].includes(path)) return htmlPage("Not found", "", 404);
	if (!who || !sameOrigin(req)) return htmlPage("Not signed in", `<p>${signInLink()}</p>`, 403);
	if (path === "/auth/logout") {
		const [, secret] = split(cookie(req, "rb_session"));
		await account(env, who.id).signOut(await sha256(secret));
		return new Response(null, { status: 302, headers: { location: "/auth/", "set-cookie": sessionCookie(req, "", 0) } });
	}
	const secret = random();
	await account(env, who.id).setToken(await sha256(secret));
	const token = `rbu_${who.id}_${secret}`;
	return htmlPage(
		"Your CLI token",
		`<p>Shown once. Put this line into <b>~/.config/review-board/env</b>; the old token no longer works.</p>
<code>REVIEW_BOARD_TOKEN=${token}</code>${url.origin === "https://review-board.pro100coder.dev" ? "" : `<p>And, for this server:</p><code>REVIEW_BOARD_URL=${esc(url.origin)}</code>`}
<p><a class="b" href="/auth/">Done</a></p>`,
	);
}

// The GitHub token is used for this one call and dropped.
async function githubUser(env, gh, code) {
	if (!code) return null;
	const t = await fetch(new URL("/login/oauth/access_token", gh), {
		method: "POST",
		headers: { accept: "application/json", "content-type": "application/json" },
		body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code }),
	}).then((r) => (r.ok ? r.json() : {}));
	if (!t.access_token) return null;
	const u = await fetch(new URL("/user", env.GITHUB_API ?? "https://api.github.com"), {
		headers: { authorization: `Bearer ${t.access_token}`, accept: "application/vnd.github+json", "user-agent": "review-board" },
	}).then((r) => (r.ok ? r.json() : {}));
	return Number.isInteger(u.id) && typeof u.login === "string" ? { id: String(u.id), login: u.login } : null;
}
