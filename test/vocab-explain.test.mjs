import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

test("Enter shares a pending request, follows linked concepts, preserves each view, and reopens from disk offline", async t => {
	const calls = [], first = Promise.withResolvers();
	const ui = await setup(t, { Gateways: "Connect services.", Gatekeeper: "Checks access." }, (model, request) => {
		calls.push({ model, request });
		return calls.length === 1 ? first.promise : response({ ...lesson, what: "A reverse proxy accepts requests.", figure: null });
	});
	for (const width of [24, 29, 30, 48]) {
		const header = plain(ui.render(width)[0]);
		assert.match(header, /^╭─ Vocabulary /);
		assert.equal(visibleWidth(header), width);
	}
	for (const key of "gate") ui.key(key);
	ui.click("Gateways");
	const list = ui.text();
	assert.match(list, /▸ Gateways/);
	assert.equal(calls.length, 0);
	ui.key("\r");
	assert.equal(ui.width(), 84);
	assert.match(ui.text(), /Preparing explanation/);
	ui.key("\x1b");
	assert.equal(ui.text(), list);
	ui.click("More");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].model, ui.ctx.model);
	assert.equal(calls[0].request.messages.length, 1);
	assert.deepEqual(JSON.parse(calls[0].request.messages[0].content), { term: "Gateways", meaning: "Connect services." });
	assert.doesNotMatch(JSON.stringify(calls[0]), /private history/);
	assert.match(calls[0].request.systemPrompt, /inner SVG markup/);
	assert.doesNotMatch(calls[0].request.systemPrompt, /"rows"/);
	first.resolve(response(lesson)); await next();
	assert.match(ui.text(), /How it works/);
	for (const width of [24, 42, 64, 84]) assert.ok(ui.render(width).length <= ui.terminal.rows - 2);
	ui.wheel(50);
	const bottom = ui.text();
	assert.ok(bottom.includes(lesson.figure.alt));
	assert.ok(ui.render().some(line => line.includes("\x1b[4:3m") && line.includes("reverse proxy")));
	ui.click(" proxy"); await next();
	assert.match(ui.text(), /reverse proxy accepts requests/);
	assert.equal(calls.length, 2);
	assert.equal(JSON.parse(readFileSync(ui.file, "utf8"))["reverse proxy"], lesson.terms[0][1]);
	ui.key("\x1b"); assert.equal(ui.text(), bottom);
	ui.key("\t"); ui.key("\r"); await next();
	assert.match(ui.text(), /reverse proxy accepts requests/);
	ui.click("Esc Back"); ui.key("\x1b"); assert.equal(ui.text(), list);
	ui.key("\x1b"); await next();
	ui.ctx.model = undefined;
	ui.open(); ui.click("Gateways"); ui.key("\r"); await next();
	assert.match(ui.text(), /A gateway connects services/);
	assert.equal(calls.length, 2);
	assert.equal(readdirSync(join(process.env.PI_CODING_AGENT_DIR, "vocab-explanations")).length, 2);
});

test("short definitions, plurals and scoped meanings lead to the right saved lesson offline", async t => {
	const entries = {
		"automated test": "One of many automated tests.",
		"graph node": "A vertex.",
		"server node": "A machine.",
		"element locator": "Used by automated tests on a node.",
	};
	const calls = [];
	const ui = await setup(t, entries, (_, request) => {
		const { term } = JSON.parse(request.messages[0].content);
		calls.push(term);
		return response({ ...lesson, what: `About ${term}.`, example: "Links: automated tests on a node.",
			terms: [["automated tests", "A plural spelling."], ["node", "An ambiguous label."]], figure: null });
	}, { aliases: { "automated tests": "automated test", node: "server node", missing: "unknown" },
		lessons: { "element locator": { node: "graph node" } } });
	for (const term of Object.keys(entries)) {
		ui.click(term); ui.key("\r"); await next(); ui.key("\x1b");
	}
	ui.ctx.model = undefined;
	for (const ch of "locator") ui.key(ch);
	const preview = ui.text();
	assert.match(preview, /▸ element locator/);
	assert.ok(ui.render().some(row => row.includes("automated tests") && row.includes("\x1b[4:3m")));
	ui.click(" tests"); await next();
	assert.match(ui.text(), /About automated test\./);
	ui.key("\x1b"); assert.equal(ui.text(), preview);
	ui.key("\t"); ui.key("\t"); ui.key("\r"); await next();
	assert.match(ui.text(), /About graph node\./);
	ui.key("\x1b"); ui.click("More"); await next();
	assert.match(ui.text(), /About element locator\./);
	ui.wheel(50); ui.click("automated tests"); await next();
	assert.match(ui.text(), /About automated test\./);
	ui.key("\x1b"); ui.click("node"); await next();
	assert.match(ui.text(), /About graph node\./);
	ui.key("\x1b"); ui.key("\x1b"); ui.key("\x1b"); await next();
	ui.open(); for (const ch of "automated tests") ui.key(ch);
	assert.match(ui.text(), /▸ automated test\b/);
	assert.ok(!ui.render().join("").includes("\x1b[4:3m"), "don't link a definition back to itself via a plural");
	assert.deepEqual(calls, Object.keys(entries));
	assert.deepEqual(JSON.parse(readFileSync(ui.file, "utf8")), entries, "aliases never create duplicate entries");
});

test("a shorter related term inside a longer link remains reachable without splitting the phrase", async t => {
	const ui = await setup(t, { "CSS selector": "A matching rule.", CSS: "A styling language.", Rule: "A declaration." },
		() => response({ ...lesson, example: "Use a CSS selector.", terms: [["CSS", "A styling language."]], figure: null }));
	ui.click("More"); await next(); ui.wheel(100);
	assert.ok(ui.render().some(row => row.includes("CSS selector")));
	assert.match(ui.text(), /Related: CSS/);
	ui.key("\x1b[Z"); ui.key("\r"); await next();
	assert.match(ui.text(), /^╭─ CSS ─/);
});

test("backing out finishes in the background and a failed image renderer leaves a readable saved diagram", async t => {
	const request = Promise.withResolvers();
	let calls = 0;
	const ui = await setup(t, { Gateways: "Connect services." }, () => { calls++; return request.promise; });
	globalThis[draw] = async () => { throw Error("no browser"); };
	ui.key("\r"); ui.key("\x1b"); ui.key("\x1b");
	request.resolve(response(lesson)); await next();
	ui.open(); ui.key("\r"); await next(); ui.wheel(100);
	assert.ok(ui.text().includes(lesson.figure.alt));
	assert.equal(calls, 1);
});

test("old saved figures remain readable offline without refreshing the lesson", async t => {
	let calls = 0;
	const ui = await setup(t, { Gateway: "An entry point." }, () => { calls++; return response(lesson); });
	ui.key("\r"); await next(); ui.key("\x1b");
	const dir = join(process.env.PI_CODING_AGENT_DIR, "vocab-explanations");
	const file = join(dir, readdirSync(dir)[0]);
	const saved = JSON.stringify({ ...lesson, figure: { kind: "flow", rows: [["Shop", "Gateway", "Orders"], ["Shop", "Gateway", "Payments"]] } });
	writeFileSync(file, saved);
	ui.ctx.model = undefined;
	ui.key("\r"); await next(); ui.wheel(100);
	assert.match(ui.text(), /Shop → Gateway → Orders/);
	assert.match(ui.text(), /Shop → Gateway → Payments/);
	assert.equal(readFileSync(file, "utf8"), saved);
	assert.equal(calls, 1);
});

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
