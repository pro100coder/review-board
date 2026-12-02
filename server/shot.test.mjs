// shot.mjs as a CLI: the focus argument keeps one change sharp and blurs the rest of the frame.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { chromium } from "playwright";

const here = path.dirname(new URL(import.meta.url).pathname);
const dir = await mkdtemp(path.join(tmpdir(), "shot-"));
// Two 1px-striped boxes: sharp stripes keep full contrast, blurred ones fade to grey.
const stripes = "background:repeating-linear-gradient(90deg,#000 0 1px,#fff 1px 2px)";
await writeFile(
	path.join(dir, "page.html"),
	`<body style="margin:0"><div id="a" style="position:absolute;left:20px;top:20px;width:100px;height:60px;${stripes}"></div>` +
		`<div id="b" style="position:absolute;left:180px;top:20px;width:100px;height:60px;${stripes}"></div></body>`,
);

const shoot = async (out, ...args) => {
	await promisify(execFile)("node", [path.join(here, "shot.mjs"), `file://${dir}/page.html`, out, ...args]);
	return out;
};

// Luminance spread (max − min) along the middle row of a CSS-px box of the PNG, at DPR 2.
const browser = await chromium.launch();
const contrast = async (png, x, y, w) => {
	const page = await browser.newPage();
	const data = (await readFile(png)).toString("base64");
	const spread = await page.evaluate(
		async ({ data, x, y, w }) => {
			const img = new Image();
			img.src = `data:image/png;base64,${data}`;
			await img.decode();
			const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
			c.drawImage(img, 0, 0);
			const row = c.getImageData(x * 2, y * 2, w * 2, 1).data.filter((_, i) => i % 4 === 0);
			return Math.max(...row) - Math.min(...row);
		},
		{ data, x, y, w },
	);
	await page.close();
	return spread;
};

test("a focus selector keeps its element sharp and blurs everything else", async () => {
	const png = await shoot(path.join(dir, "focus.png"), "320", "100", "viewport", "0", "#a");
	assert.ok((await contrast(png, 40, 50, 60)) > 200, "focused box keeps its stripes");
	assert.ok((await contrast(png, 200, 50, 60)) < 60, "the other box is blurred");
});

test("without a focus selector nothing is blurred", async () => {
	const png = await shoot(path.join(dir, "plain.png"), "320", "100", "viewport");
	assert.ok((await contrast(png, 200, 50, 60)) > 200);
});

test("in an element shot the focus box is placed relative to that element", async () => {
	// body clip: a wrong origin would shift the sharp hole off #b.
	const png = await shoot(path.join(dir, "clip.png"), "320", "100", "#b", "0", "#b");
	assert.ok((await contrast(png, 20, 30, 60)) > 200);
});

test.after(() => browser.close());
