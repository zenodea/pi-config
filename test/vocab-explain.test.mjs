import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities, stripTerminalSequences as plain, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme } from "../extensions/lib/live.ts";

const draw = Symbol.for("dotfiles.pi.figure.render");
const next = () => new Promise(resolve => setImmediate(resolve));
const lesson = {
	what: "A gateway connects services.",
	why: "Apps can use one address instead of many.",
	how: "The gateway reads the request and chooses its destination. ".repeat(6),
	example: "A shop uses a reverse proxy to route payments and orders.",
	terms: [["reverse proxy", "A server that passes requests to other servers."]],
	figure: {
		height: 240,
		svg: "<path d='M100 120H350Q410 120 570 30M350 120Q410 120 570 210' fill='none' stroke='var(--blue)'/><circle cx='350' cy='120' r='20'/>",
		alt: "The shop reaches both orders and payments through the gateway.",
		caption: "One entrance, two destinations.",
	},
};
const response = data => ({ stopReason: "stop", content: [{ type: "text", text: JSON.stringify(data) }] });

async function setup(t, entries, complete, linkMap) {
	const dir = mkdtempSync(join(tmpdir(), "pi-lesson-"));
	const saved = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_SUBAGENT: process.env.PI_SUBAGENT };
	const caps = getCapabilities(), renderer = globalThis[draw];
	process.env.PI_CODING_AGENT_DIR = dir;
	delete process.env.PI_SUBAGENT;
	delete globalThis[draw];
	t.after(() => {
		for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
		setCapabilities(caps);
		if (renderer) globalThis[draw] = renderer; else delete globalThis[draw];
		rmSync(dir, { recursive: true, force: true });
	});
	setCapabilities({ ...caps, images: null });
	initTheme("dark", false);
	const file = join(dir, "vocab.json");
	writeFileSync(file, JSON.stringify(entries));
	if (linkMap) writeFileSync(join(dir, "vocab-links.json"), JSON.stringify(linkMap));
	const vocab = (await import(`../extensions/vocab.ts?dir=${dir}`)).default;
	let command, popup, options;
	const terminal = { rows: 20 };
	const ctx = {
		mode: "tui", model: { id: "selected" }, modelRegistry: { complete },
		sessionManager: { getBranch: () => [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "private history" }] } }] },
		ui: { custom: (factory, config) => new Promise(resolve => {
			options = config.overlayOptions;
			popup = factory({ requestRender() {}, terminal }, liveTheme(), { matches: () => false }, () => { popup.dispose(); resolve(); });
		}) },
	};
	vocab({ on() {}, events: { on() {} }, registerShortcut() {}, registerCommand: (_name, cmd) => command = cmd });
	const open = () => { void command.handler("", ctx); };
	open();
	const key = data => popup.handleInput(data);
	const render = (width = options.width) => {
		const lines = popup.render(width);
		assert.ok(lines.every(line => visibleWidth(line) <= width), `exceeded ${width} columns`);
		return lines;
	};
	const text = () => render().map(plain).join("\n");
	const click = label => {
		const rows = render().map(plain);
		const y = rows.findIndex(line => line.includes(label));
		assert.notEqual(y, -1, `${label} missing in ${rows.join("\n")}`);
		popup.handleMouse({ type: "click", button: "left", x: visibleWidth(rows[y].split(label)[0]), y, width: options.width });
	};
	return { ctx, terminal, file, open, key, text, click, render, width: () => options.width, wheel: n => popup.handleMouse({ type: "wheel", wheelDelta: n }) };
}

test("after retry, freeform SVG stays inside an image, scrolls in the popup and is saved", async t => {
	let requests = 0, drawings = 0;
	const figure = { ...lesson.figure, svg: lesson.figure.svg + '<script>alert(1)</script><text>“Orders”</text>' };
	const ui = await setup(t, { Gateway: "An entry point." }, () => ++requests === 1 ? response({}) : response({ ...lesson, figure }));
	const png = Buffer.alloc(24);
	png.writeUInt32BE(0x89504e47); png.writeUInt32BE(800, 16); png.writeUInt32BE(240, 20);
	let markup;
	globalThis[draw] = async html => { drawings++; markup = html; return png.toString("base64"); };
	setCapabilities({ ...getCapabilities(), images: "kitty" });
	ui.key("\r"); await next();
	assert.match(ui.text(), /retry/i);
	ui.key("\r"); await next();
	assert.equal(requests, 2);
	const encoded = markup.match(/^<img alt="" src="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)">$/);
	assert.ok(encoded, "model markup never becomes page HTML");
	const svg = Buffer.from(encoded[1], "base64").toString();
	assert.ok(svg.includes(figure.svg));
	assert.match(svg, /height="240"/);
	assert.match(svg, /--blue:#/);
	ui.wheel(100);
	assert.ok(ui.render().some(line => line.includes("\x1b_G")));
	assert.match(ui.text(), /One entrance/);
	ui.terminal.rows = 10;
	assert.ok(ui.render().some(line => /\x1b_G[^;]*,h=\d+,r=[1-5];/.test(line)));
	ui.key("\x1b");
	assert.equal(ui.render().length, 8, "short panes still fit the button and border");
	ui.click("More"); await next();
	ui.wheel(100);
	assert.ok(ui.render().some(line => line.includes("\x1b_G")));
	assert.equal(drawings, 1); assert.equal(requests, 2);
});
