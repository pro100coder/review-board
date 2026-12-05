// Board files on disk: scaffold, build the page, read decisions back (votes live in the Worker).
// Layout of a review dir:
//   board.json                     {"title", "lead", "groups": {"<key>": "<label>"}, "scale": 2, "id"}; id set by the first build
//   <group>/manifest.json          items (schema in skills/review-board/reference/items.md)
//   out/                           the built page; marks/  marks drawn onto screenshots
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { renderBoard } from "./render.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const SEVERITIES = ["high", "medium", "low"];
// Chromium canvases stop at 32767px a side; taller shots are cut there.
const MAX_H = 32000;
// A live prototype is one self-contained file; this keeps a board within its server budget.
const PROTO_MAX = 5 * 2 ** 20;
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
export const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

// Review dirs must sit under root: it is the only host folder the container sees.
export function inRoot(root, dir) {
	const base = root ? path.resolve(root) : null;
	return path.isAbsolute(dir) && (!base || dir === base || dir.startsWith(base + path.sep));
}

export async function initBoard(dir, title, groups) {
	if (existsSync(path.join(dir, "board.json"))) throw new Error(`${dir}/board.json exists; pick another review dir`);
	const bad = Object.keys(groups).filter((g) => !/^[a-z0-9-]+$/.test(g));
	if (!Object.keys(groups).length || bad.length) throw new Error(`group keys must be a-z, 0-9, -: ${bad.join(", ") || "(none given)"}`);
	await mkdir(dir, { recursive: true });
	await writeFile(
		path.join(dir, "board.json"),
		`${JSON.stringify({ title, lead: "Decide on each proposal and leave a comment or a mark.", scale: 2, groups }, null, 2)}\n`,
	);
	for (const g of Object.keys(groups)) {
		for (const sub of ["before", "after", "proto"]) await mkdir(path.join(dir, g, sub), { recursive: true });
		await writeFile(path.join(dir, g, "manifest.json"), "[]\n");
		await writeFile(
			path.join(dir, g, "capture.sh"),
			`#!/bin/sh\n# Every command that produces ${g}/before/*.png and ${g}/after/*.png, so the board can be re-shot.\n# Same frame for both shots: same viewport, clip box and deviceScaleFactor 2. A new screen has only after/.\nset -e\ncd "$(dirname "$0")"\n`,
			{ mode: 0o755 },
		);
	}
	for (const f of ["shot.mjs", "dpr2-preload.mjs"]) await copyFile(path.join(here, f), path.join(dir, f));
}

async function loadItems(dir, board, errors) {
	const items = [];
	for (const group of Object.keys(board.groups)) {
		const file = path.join(dir, group, "manifest.json");
		if (!existsSync(file)) {
			errors.push(`${group}: no manifest.json`);
			continue;
		}
		let list;
		try {
			list = await readJson(file);
		} catch {
			errors.push(`${group}: manifest.json is not valid JSON`);
			continue;
		}
		if (!Array.isArray(list)) {
			errors.push(`${group}: manifest.json must be an array of items`);
			continue;
		}
		for (const it of list) items.push({ ...it, group, kind: it.kind ?? "image" });
	}
	return items;
}

// Errors break the page (the board is not served); warnings are reported and the board still builds.
export async function buildBoard(dir) {
	const board = await readJson(path.join(dir, "board.json"));
	const errors = [];
	const warnings = [];
	const out = path.join(dir, "out");
	await rm(out, { recursive: true, force: true });
	await mkdir(path.join(out, "img"), { recursive: true });
	await mkdir(path.join(out, "proto"), { recursive: true });

	const browser = await chromium.launch();
	const page = await browser.newPage();
	async function encode(src, base) {
		const buf = await readFile(src);
		const { w, h } = pngSize(buf);
		const webp = await page.evaluate(
			async ([data, maxH]) => {
				const img = new Image();
				img.src = data;
				await img.decode();
				const c = document.createElement("canvas");
				c.width = img.naturalWidth;
				c.height = Math.min(img.naturalHeight, maxH);
				c.getContext("2d").drawImage(img, 0, 0);
				return c.toDataURL("image/webp", 0.92).split(",")[1];
			},
			[`data:image/png;base64,${buf.toString("base64")}`, MAX_H],
		);
		await writeFile(path.join(out, "img", `${base}.webp`), Buffer.from(webp, "base64"));
		return { file: `img/${base}.webp`, w, h: Math.min(h, MAX_H) };
	}

	// A live prototype is served on its own, so it must carry everything it shows: the page that runs
	// it lets it load nothing. Loading it here names whatever it would miss. Cards sharing a prototype
	// share one copy.
	const copied = new Map();
	async function live(src, name) {
		if (copied.has(src)) return copied.get(src);
		if (!existsSync(src)) return { error: `no prototype at ${path.relative(dir, src)}` };
		const size = (await stat(src)).size;
		if (size > PROTO_MAX) return { error: `the live prototype is ${(size / 2 ** 20).toFixed(1)} MB, at most ${PROTO_MAX / 2 ** 20} MB` };
		const p = await browser.newPage();
		const url = `file://${src}`;
		const loads = [];
		p.on("request", (r) => r.url() !== url && !r.url().startsWith("data:") && loads.push(r.url()));
		await p.route(/^https?:/, (r) => r.abort());
		await p.goto(url, { waitUntil: "load" }).catch(() => {});
		// Scripts often fetch right after load.
		await p.waitForTimeout(150);
		await p.close();
		const got = loads.length
			? { error: `the live prototype loads ${loads.join(", ")}; inline everything (CSS, scripts, images and fonts as data: URLs)` }
			: { file: `proto/${name}` };
		if (got.file) await copyFile(src, path.join(out, got.file));
		copied.set(src, got);
		return got;
	}

	const items = [];
	const ids = new Set();
	try {
		for (const it of await loadItems(dir, board, errors)) {
			if (typeof it.id !== "string" || !/^[a-z0-9-]+$/.test(it.id)) {
				errors.push(`${it.group}: item id ${JSON.stringify(it.id)} must be kebab-case`);
				continue;
			}
			if (ids.has(it.id)) {
				errors.push(`${it.id}: duplicate id`);
				continue;
			}
			ids.add(it.id);
			for (const f of ["element", "problem", "change"]) if (typeof it[f] !== "string" || !it[f].trim()) warnings.push(`${it.id}: no ${f}`);
			if (it.severity !== undefined && !SEVERITIES.includes(it.severity)) warnings.push(`${it.id}: severity ${it.severity}, expected ${SEVERITIES.join("/")}`);
			const item = { ...it };
			if (it.kind === "image") {
				// No before: a design made from scratch, shown as the proposal alone.
				const sides = it.before == null ? ["after"] : ["before", "after"];
				const files = sides.map((s) => path.join(dir, it.group, String(it[s])));
				if (!files.every((f) => existsSync(f))) {
					errors.push(`${it.id}: missing image`);
					continue;
				}
				const a = await encode(files.at(-1), `${it.id}-after`);
				const b = sides.length > 1 ? await encode(files[0], `${it.id}-before`) : null;
				const scale = it.scale ?? board.scales?.[it.group] ?? board.scale ?? 1;
				// Unequal widths mean the two shots were not taken in the same frame: the slider would lie.
				if (b && b.w !== a.w) {
					errors.push(`${it.id}: before is ${b.w}px wide, after ${a.w}px; shoot both in the same frame`);
					continue;
				}
				if (scale !== 2) warnings.push(`${it.id}: scale ${scale}, expected 2 (deviceScaleFactor 2 shots)`);
				// Same threshold as startMode() in the template: a 1–2px rounding difference keeps the slider.
				if (b && Math.abs(b.h - a.h) > 2 * scale) warnings.push(`${it.id}: heights ${b.h}/${a.h}, opens side by side`);
				Object.assign(item, { after: a.file, aw: a.w, ah: a.h, scale }, b && { before: b.file, bw: b.w, bh: b.h });
			} else if (it.kind === "text") {
				const bad = typeof it.after !== "string" ? "needs an after string" : it.before != null && typeof it.before !== "string" ? "has a before that is not a string" : "";
				if (bad) {
					errors.push(`${it.id}: text item ${bad}`);
					continue;
				}
			} else {
				errors.push(`${it.id}: kind ${it.kind}, expected image or text`);
				continue;
			}
			if (it.live) {
				const got = it.kind !== "image" ? { error: "live needs an image item, with a screenshot of the prototype as after" }
					: !it.proto ? { error: "live needs a proto file" }
					: await live(path.join(dir, it.group, it.proto), `${it.group}-${path.basename(it.proto)}`);
				if (got.error) {
					errors.push(`${it.id}: ${got.error}`);
					continue;
				}
				item.live = got.file;
			}
			// Relative: the board is uploaded, and an absolute path would carry the user's home dir.
			if (it.proto) item.proto = path.join(it.group, it.proto);
			items.push(item);
		}
	} finally {
		await browser.close();
	}

	// board.json is what the Worker gets; index.html is the same page as a local preview.
	const data = { title: board.title, lead: board.lead ?? "", groups: board.groups, items };
	await writeFile(path.join(out, "board.json"), JSON.stringify(data));
	await writeFile(path.join(out, "index.html"), renderBoard(await readFile(path.join(here, "board.template.html"), "utf8"), data));
	return { items: items.length, errors, warnings };
}

// A comment carries `marks` (several strokes); boards from the Artifact era saved one `mark`.
const strokesOf = (c) => c.marks ?? (c.mark ? [c.mark] : []);

// Decisions per item, comments in time order, every stroke numbered per item like the board
// does, and drawn onto its screenshot under <dir>/marks/<item>-<side>.png.
// store: the Worker's collections, {decisions, comments, state}, each {docId: data}.
export async function getDecisions(dir, { decisions = {}, comments: stored = {}, state = {} }) {
	const board = await readJson(path.join(dir, "board.json"));
	const items = await loadItems(dir, board, []);
	const comments = Object.entries(stored)
		.map(([cid, c]) => ({ cid, ...c }))
		.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));

	const out = { done: !!state.done, tally: { yes: 0, no: 0, discuss: 0, none: 0 }, yes: [], no: [], discuss: [], none: [] };
	const toDraw = [];
	for (const it of items) {
		let n = 0;
		const list = comments.filter((c) => c.item === it.id).map((c) => ({
			text: c.text,
			at: c.at,
			marks: strokesOf(c).map((m) => ({ n: ++n, side: m.side, pts: m.pts })),
		}));
		// A card made from scratch has no before shot to draw on.
		for (const c of list) for (const m of c.marks) if (it.kind === "image" && it[m.side] != null) {
			m.png = path.join(dir, "marks", `${it.id}-${m.side}.png`);
			toDraw.push({ it, m, text: c.text });
		}
		const status = decisions[it.id]?.status ?? "none";
		const key = status in out.tally ? status : "none";
		out.tally[key]++;
		out[key].push({ id: it.id, element: it.element, problem: it.problem, change: it.change, proto: it.proto && path.join(dir, it.group, it.proto), comments: list.map(({ text, marks }) => ({ text, marks: marks.map(({ n, side, png }) => ({ n, side, ...(png && { png }) })) })) });
	}
	if (toDraw.length) await drawMarks(dir, toDraw);
	return out;
}

async function drawMarks(dir, toDraw) {
	await mkdir(path.join(dir, "marks"), { recursive: true });
	const bySide = new Map();
	for (const d of toDraw) {
		const key = `${d.it.id}-${d.m.side}`;
		if (!bySide.has(key)) bySide.set(key, { it: d.it, side: d.m.side, marks: [] });
		bySide.get(key).marks.push(d.m);
	}
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		for (const [key, { it, side, marks }] of bySide) {
			const src = await readFile(path.join(dir, it.group, it[side]));
			await page.setContent(`<body style="margin:0"><img id="i" style="display:block" src="data:image/png;base64,${src.toString("base64")}"></body>`);
			const { w, h } = await page.evaluate(async () => { const i = document.getElementById("i"); await i.decode(); return { w: i.naturalWidth, h: i.naturalHeight }; });
			await page.setViewportSize({ width: w, height: Math.min(h, 16000) });
			await page.evaluate(({ marks, w, h }) => {
				const ns = "http://www.w3.org/2000/svg";
				const svg = document.createElementNS(ns, "svg");
				svg.setAttribute("width", w);
				svg.setAttribute("height", h);
				svg.style.cssText = "position:absolute;left:0;top:0";
				const stroke = Math.max(3, Math.round(w / 300));
				for (const m of marks) {
					const pts = m.pts.map(([x, y]) => [x * w, y * h]);
					if (pts.length > 1) {
						const p = document.createElementNS(ns, "path");
						p.setAttribute("d", pts.map((q, i) => `${i ? "L" : "M"}${q[0]} ${q[1]}`).join(" "));
						p.setAttribute("style", `fill:none;stroke:#e5195f;stroke-width:${stroke};stroke-linecap:round;stroke-linejoin:round`);
						svg.append(p);
					}
					const [x, y] = pts[0];
					const r = stroke * 4;
					const c = document.createElementNS(ns, "circle");
					c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", r);
					c.setAttribute("style", "fill:#e5195f;stroke:#fff;stroke-width:2");
					const t = document.createElementNS(ns, "text");
					t.setAttribute("x", x); t.setAttribute("y", y);
					t.setAttribute("style", `fill:#fff;font:700 ${r * 1.2}px sans-serif;text-anchor:middle;dominant-baseline:central`);
					t.textContent = String(m.n);
					svg.append(c, t);
				}
				document.body.style.position = "relative";
				document.body.append(svg);
			}, { marks, w, h });
			await page.screenshot({ path: path.join(dir, "marks", `${key}.png`), fullPage: true });
		}
	} finally {
		await browser.close();
	}
}
