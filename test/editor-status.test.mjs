import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import footer from "../extensions/footer.ts";
import modal from "../extensions/modal-editor.ts";
import working from "../extensions/working.ts";

const statusKey = Symbol.for("dotfiles.pi.status-line");
const identity = s => s;
const theme = { fg: (_, s) => s, italic: identity };
function handlers(extension) {
	const events = {};
	extension({ registerCommand() {}, on: (name, fn) => events[name] = fn, getThinkingLevel: () => "high" });
	return events;
}

test("footer reports the local branch's cost, measured context and grouped extension statuses", () => {
	const entries = [];
	const statuses = new Map([["a", " ready\n now"], ["permission-mode", "yolo"], ["permission-classifier", "judge:provider/checker"]]);
	let component;
	handlers(footer).session_start({}, {
		mode: "tui", model: { id: "model", reasoning: true },
		sessionManager: { getLeafId: () => String(entries.length), getBranch: () => entries },
		getContextUsage: () => ({ percent: 72, contextWindow: 128000 }),
		ui: { setFooter: factory => component = factory({}, theme, { getExtensionStatuses: () => statuses }) },
	});
	try {
		const line = globalThis[statusKey];
		assert.equal(line(), "model • high │ $0.000 ?/128k │ checker · yolo │ ready now");
		entries.push({ type: "message", message: { role: "assistant", usage: { cost: { total: 0.123 } } } });
		assert.equal(line(), "model • high │ $0.123 72.0%/128k │ checker · yolo │ ready now");
		assert.deepEqual(component.render(100), []);
	} finally { component.dispose(); }
	assert.equal(globalThis[statusKey], undefined);
});

test("the real editor fits the status beside the mode, keeps scroll hints and puts suggestions above the cursor", async t => {
	const host = { requestRender() {}, terminal: { rows: 18, write: t.mock.fn() }, setShowHardwareCursor: t.mock.fn() };
	const selectList = Object.fromEntries(["selectedPrefix", "selectedText", "description", "scrollInfo", "noMatch"].map(key => [key, identity]));
	const ui = { setEditorComponent: factory => { editor = factory(host, { selectList, borderColor: identity }, { matches: () => false }); } };
	let editor;
	const events = handlers(modal);
	events.session_start({}, { ui });
	t.after(() => { events.session_shutdown({ reason: "quit" }); delete globalThis[statusKey]; delete globalThis[Symbol.for("dotfiles.pi.hear")]; });
	globalThis[statusKey] = () => "\x1b[34m模型 • high\x1b[0m";
	editor.focused = true;
	for (const width of [1, 7, 8, 9, 10, 12, 13, 18, 24, 80]) {
		const border = editor.render(width).at(-1);
		assert.equal(visibleWidth(border), width);
		if (width >= 8) assert.ok(plain(border).endsWith(" NORMAL "));
		if (width === 18) assert.ok(plain(border).includes("…"));
		if (width === 80) assert.ok(plain(border).includes("模型 • high"));
	}
	assert.ok(host.setShowHardwareCursor.mock.calls[0].arguments[0]);
	editor.setText("one\ntwo\nthree\nfour\nfive\nsix\nseven");
	editor.handleInput("g"); editor.handleInput("g");
	assert.match(plain(editor.render(32).at(-1)), /↓ 2 more .* NORMAL $/);
	editor.setText("");
	editor.handleInput("i");
	editor.setAutocompleteProvider({ getSuggestions: async () => ({ prefix: "/", items: [{ label: "suggestion", value: "/test" }] }) });
	editor.handleInput("/");
	await new Promise(resolve => setImmediate(resolve));
	const rows = editor.render(40);
	const item = rows.findIndex(row => row.includes("suggestion"));
	assert.ok(item >= 0 && rows.findIndex(row => row.includes(CURSOR_MARKER)) > item);
	assert.match(plain(rows.at(-1)), /模型 • high.* INSERT $/);
	assert.deepEqual(host.terminal.write.mock.calls.map(call => call.arguments[0]), ["\x1b[2 q", "\x1b[6 q"]);
});

test("the timer and stream update figures without restarting a same-accent spinner", t => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 100 });
	const events = handlers(working);
	let accent = "blue";
	const ui = { theme: { ...theme, getFgAnsi: () => accent, fg: (color, s) => color === "accent" ? `${accent}:${s}` : s }, setWorkingIndicator: t.mock.fn(), setWorkingMessage: t.mock.fn() };
	const ctx = { mode: "tui", ui };
	const event = { message: { role: "assistant", content: [{ type: "text", text: "abcdefghijkl" }], usage: { input: 10, cacheRead: 5, cacheWrite: 2, output: 1 } } };
	const message = () => ui.setWorkingMessage.mock.calls.at(-1).arguments[0];
	events.agent_start({}, ctx);
	events.message_update(event, ctx);
	assert.equal(message(), "0s · ↑17 · ↓3");
	events.message_end(event, ctx);
	t.mock.timers.tick(1000);
	assert.equal(message(), "1s · ↑17 · ↓1");
	assert.equal(ui.setWorkingIndicator.mock.callCount(), 1);
	accent = "red";
	t.mock.timers.tick(60000);
	assert.equal(message(), "1m01s · ↑17 · ↓1");
	assert.equal(ui.setWorkingIndicator.mock.callCount(), 2);
	assert.equal(ui.setWorkingIndicator.mock.calls[1].arguments[0].frames[0], "red:⠋");
	events.agent_end({}, ctx);
	t.mock.timers.tick(1000);
	assert.equal(message(), undefined);
	events.agent_start({}, ctx);
	assert.equal(ui.setWorkingIndicator.mock.callCount(), 3);
	assert.equal(message(), "0s · ↑0 · ↓0");
	events.session_shutdown({}, ctx);
});
