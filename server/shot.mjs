// Screenshot helper for "before" shots and prototype "after" shots.
// Usage: <runtime> shot.mjs <url> <out.png> [width=1440] [height=900] [selector|full|viewport] [scrollY=0]
// Shots are taken at deviceScaleFactor 2 (DPR env overrides): set "scale": 2 in board.json.
// Light scheme, reduced motion, third-party requests blocked, common overlays hidden.
import { chromium } from "playwright";

const [url, out, w = "1440", h = "900", target = "viewport", scrollY = "0"] =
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
if (target === "full") await page.screenshot({ path: out, fullPage: true });
else if (target === "viewport") await page.screenshot({ path: out });
else {
	const el = page.locator(target).first();
	await el.scrollIntoViewIfNeeded({ timeout: 10000 });
	await page.waitForTimeout(400);
	await el.screenshot({ path: out });
}
await browser.close();
console.log("saved", out);
