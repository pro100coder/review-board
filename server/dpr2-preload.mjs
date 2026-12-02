// Forces deviceScaleFactor on every Playwright context and page, so capture scripts written
// for 1x shoot at 2x without edits: <runtime> --preload <this file> <script> (DPR env overrides 2).
import { chromium } from "playwright";

const dpr = +(process.env.DPR ?? 2);
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
	const browser = await launch(...args);
	const newContext = browser.newContext.bind(browser);
	const newPage = browser.newPage.bind(browser);
	browser.newContext = (opts = {}) => newContext({ ...opts, deviceScaleFactor: dpr });
	browser.newPage = (opts = {}) => newPage({ ...opts, deviceScaleFactor: dpr });
	return browser;
};
