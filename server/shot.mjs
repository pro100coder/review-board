// Screenshot helper for "before" shots and prototype "after" shots.
// Usage: <runtime> shot.mjs <url> <out.png> [width=1440] [height=900] [selector|full|viewport] [scrollY=0] [focus]
// focus: a CSS selector of the elements this item changes; everything else in the shot is blurred.
// Shots are taken at deviceScaleFactor 2 (DPR env overrides): set "scale": 2 in board.json.
// Light scheme, reduced motion, third-party requests blocked, common overlays hidden.
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const [url, out, w = "1440", h = "900", target = "viewport", scrollY = "0", focus = ""] =
	process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({
	viewport: { width: +w, height: +h },
	deviceScaleFactor: +(process.env.DPR ?? 2),
});
await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
// Only the page under review (and loopback) load; third parties stay offline.
const local = new Set(["localhost", "127.0.0.1", ...(url.startsWith("http") ? [new URL(url).hostname] : [])]);
await page.route(
	(u) => u.protocol !== "file:" && !local.has(u.hostname),
	(r) => r.abort(),
);
await page.goto(url, { waitUntil: "load" });
// Cookie banners and dev toolbars cover the element under review.
await page.addStyleTag({
	content:
		"astro-dev-toolbar,[class*=cookie i],[id*=cookie i],[class*=consent i]{display:none!important}",
});
await page.waitForTimeout(600);
if (+scrollY) {
	await page.evaluate((y) => scrollTo(0, y), +scrollY);
	await page.waitForTimeout(400);
}
let shot;
// Top-left corner of the shot in client coordinates, so focus boxes land on the right pixels.
let origin = { x: 0, y: 0 };
if (target === "full") {
	origin = await page.evaluate(() => ({ x: -scrollX, y: -scrollY }));
	shot = () => page.screenshot({ fullPage: true });
} else if (target === "viewport") shot = () => page.screenshot();
else {
	const el = page.locator(target).first();
	await el.scrollIntoViewIfNeeded({ timeout: 10000 });
	await page.waitForTimeout(400);
	origin = await el.evaluate((e) => e.getBoundingClientRect());
	shot = () => el.screenshot();
}
// A prototype often carries several changes at once; blurring all but this item's own
// elements keeps one card showing one difference.
const boxes = focus
	? await page.$$eval(focus, (els) => els.map((e) => e.getBoundingClientRect().toJSON()))
	: [];
if (focus && !boxes.length) throw new Error(`focus selector matched nothing: ${focus}`);
const png = await shot();
if (!boxes.length) await writeFile(out, png);
else {
	const dpr = +(process.env.DPR ?? 2);
	const pad = 8;
	const holes = boxes.map((b) => [b.x - origin.x - pad, b.y - origin.y - pad, b.width + 2 * pad, b.height + 2 * pad].map((v) => Math.round(v * dpr)));
	const canvas = await browser.newPage();
	const data = await canvas.evaluate(
		async ({ src, holes, blur }) => {
			const img = new Image();
			img.src = src;
			await img.decode();
			const c = new OffscreenCanvas(img.width, img.height);
			const ctx = c.getContext("2d");
			ctx.filter = `blur(${blur}px)`;
			ctx.drawImage(img, 0, 0);
			ctx.filter = "none";
			for (const [x, y, w, h] of holes) ctx.drawImage(img, x, y, w, h, x, y, w, h);
			const bytes = new Uint8Array(await (await c.convertToBlob()).arrayBuffer());
			let s = "";
			for (const b of bytes) s += String.fromCharCode(b);
			return btoa(s);
		},
		{ src: `data:image/png;base64,${png.toString("base64")}`, holes, blur: 6 * dpr },
	);
	await writeFile(out, Buffer.from(data, "base64"));
}
await browser.close();
console.log("saved", out);
