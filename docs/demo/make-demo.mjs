// Makes the README's demo assets from the made-up landing page in this folder: shoots before.html
// and after.html, publishes a board to a local Worker, then screenshots it (docs/assets/board.png)
// and records a short session (docs/assets/demo.webm, turned into demo.gif by ffmpeg).
// Run from the repo root:
//   REVIEW_ROOT=. docker compose run --rm board node /work/docs/demo/make-demo.mjs
//   docker compose run --rm ffmpeg -y -i /work/docs/assets/demo.webm \
//     -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer" \
//     /work/docs/assets/demo.gif
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "/opt/rb/server/cli.mjs";

// The script lives in the mounted repo, the packages in the image.
const require = createRequire("/opt/rb/package.json");
const { chromium } = require("playwright");
const { unstable_startWorker } = require("wrangler");

const demo = "/work/docs/demo";
const assets = "/work/docs/assets";
const root = await mkdtemp(path.join(tmpdir(), "demo-"));
const dir = path.join(root, "design", "review-landing");
const worker = await unstable_startWorker({
	config: "/opt/rb/worker/wrangler.jsonc",
	dev: { server: { hostname: "127.0.0.1", port: 0 }, inspector: false, persist: false },
});
const url = (await worker.url).origin;
const cli = async (...args) => {
	const r = await run(args, { root, url, token: "" });
	if (r.code) throw new Error(JSON.stringify(r.out));
	return r.out;
};
const browser = await chromium.launch();

try {
	await cli("init", dir, "Tidewater: landing page review", JSON.stringify({ home: "Home page" }));
	const shoot = await browser.newPage({ viewport: { width: 1200, height: 700 }, deviceScaleFactor: 2 });
	for (const side of ["before", "after"]) {
		await shoot.goto(`file://${demo}/${side}.html`);
		await shoot.locator("#hero").screenshot({ path: path.join(dir, "home", side, "home-hero.png") });
		await shoot.locator("nav").screenshot({ path: path.join(dir, "home", side, "home-nav.png") });
	}
	await shoot.close();
	const shot = (id, extra) => ({ id, page: "Home", route: "/", before: `before/${id}.png`, after: `after/${id}.png`, viewport: "desktop", ...extra });
	await writeFile(path.join(dir, "home", "manifest.json"), JSON.stringify([
		shot("home-hero", { element: "Hero", severity: "high", problem: "The headline hedges ('maybe', 'some of') and the low-contrast grey type reads as disabled. Three equal buttons leave no obvious next step.", change: "A confident headline at 46px in full-contrast ink, a two-line subhead about one benefit, and one primary 'Start free' button with a quiet secondary link." }),
		shot("home-nav", { element: "Top navigation", severity: "medium", problem: "Six links compete with the hero; Blog and Docs are rarely used from the landing page.", change: "Keep Features, Pricing and Sign in; move Blog and Docs to the footer." }),
		{ id: "home-meta", kind: "text", page: "Home", route: "/", element: "Page title and meta description", severity: "low", problem: "The title says nothing a search result can use.", change: "Lead with the benefit and keep it under 60 characters.", before: "Tidewater - Home", after: "Tidewater: notes that find you when you need them" },
	]));
	const { url: board } = await cli("build", dir);

	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "light", recordVideo: { dir: root, size: { width: 1280, height: 800 } } });
	const rec = await ctx.newPage();
	const pause = (ms) => rec.waitForTimeout(ms);
	await rec.goto(board);
	await rec.locator('#home-hero .dec button[data-v="yes"]').waitFor();
	await pause(800);
	await rec.locator("#home-hero").evaluate((a) => scrollTo({ top: a.getBoundingClientRect().top + scrollY - 24, behavior: "smooth" }));
	await pause(900);
	// Drag the slider across the hero: unchanged pixels stay put, only the change moves.
	const box = await rec.locator("#home-hero .compare").boundingBox();
	const y = box.y + box.height / 2;
	await rec.mouse.move(box.x + box.width / 2, y);
	await rec.mouse.down();
	for (const f of [0.35, 0.15, 0.3, 0.6, 0.85, 0.7, 0.5]) await rec.mouse.move(box.x + box.width * f, y, { steps: 12 });
	await rec.mouse.up();
	await pause(500);
	// A numbered mark with its comment.
	await rec.locator("#home-hero .draw-btn").click();
	await pause(500);
	const ink = await rec.locator('#home-hero .shot[data-side="after"] .ink').boundingBox();
	await rec.mouse.click(ink.x + ink.width * 0.1, ink.y + ink.height * 0.76);
	await rec.locator("#home-hero .mark-form textarea").pressSequentially("Make the button a little larger", { delay: 35 });
	await rec.locator("#home-hero .mark-form .btn").click();
	await pause(500);
	await rec.locator('#home-hero .dec button[data-v="yes"]').click();
	await pause(700);
	await rec.locator('[data-step="1"]').click();
	await pause(1000);
	await rec.locator('#home-nav .dec button[data-v="discuss"]').click();
	await pause(600);
	await rec.locator('[data-step="1"]').click();
	await pause(1000);
	await rec.locator('#home-meta .dec button[data-v="yes"]').click();
	await pause(600);
	await rec.evaluate(() => scrollTo({ top: 0, behavior: "smooth" }));
	await pause(800);
	await rec.locator("#done").click();
	await pause(1400);
	const video = rec.video();
	await ctx.close();
	// copy, not rename: /tmp and the mounted repo are different filesystems.
	await copyFile(await video.path(), path.join(assets, "demo.webm"));

	// The still, after the session: the hero card with its vote and numbered mark, side by side,
	// since the hero's text column sits on one side and a slider shows only part of it.
	const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: "light" });
	await page.goto(board);
	await page.locator('#home-hero .dec button[aria-pressed="true"]').waitFor();
	await page.locator('#home-hero .seg button[data-m="side"]').click();
	await page.locator("#home-hero").evaluate((a) => scrollTo(0, a.getBoundingClientRect().top + scrollY - 24));
	await page.waitForTimeout(400);
	await page.screenshot({ path: path.join(assets, "board.png") });
	console.log("saved", path.join(assets, "board.png"), path.join(assets, "demo.webm"));
} finally {
	await browser.close();
	await worker.dispose();
	await rm(root, { recursive: true, force: true });
}
