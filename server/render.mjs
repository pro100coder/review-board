// The board page from its data. One function for the local preview (board.mjs) and the Worker, so
// what the agent previews is what the owner gets.
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// `head` is extra markup for <head> (the Worker's shim). The data goes in before the title, and
// both through functions, so neither "$&" nor a placeholder inside the data is ever expanded.
export function renderBoard(template, data, head = "") {
	// "</" inside JSON would close the inline <script>, "<!--" would change how it is parsed.
	const json = JSON.stringify(data).replaceAll("</", "<\\/").replaceAll("<!--", "<\\!--");
	return template
		.replace("/*BOARD*/{}", () => json)
		.replace("{{TITLE}}", () => esc(data.title))
		.replace("</head>", () => `${head}</head>`);
}
