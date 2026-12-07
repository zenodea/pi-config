import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { CombinedAutocompleteProvider, CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import modal from "../extensions/modal-editor.ts";

function prompt(t) {
	const cwd = mkdtempSync(join(tmpdir(), "pi-slash-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, "docs"));
	mkdirSync(join(cwd, "docs", "how to"));
	writeFileSync(join(cwd, "docs", "how to", "two words.md"), "");
	writeFileSync(join(cwd, "README.md"), "");
	const provider = new CombinedAutocompleteProvider([
		{ name: "model", getArgumentCompletions: () => [{ label: "local", value: "local" }] }, { name: "skill:review" },
	], cwd);
	let editor;
	const events = {};
	modal({ registerCommand() {}, on: (name, fn) => events[name] = fn });
	const selectList = Object.fromEntries(["selectedPrefix", "selectedText", "description", "scrollInfo", "noMatch"].map(key => [key, s => s]));
	events.session_start({}, { ui: { setEditorComponent: make => {
		editor = make({ requestRender() {}, terminal: { rows: 24 } }, { borderColor: s => s, selectList }, { matches: () => false });
	} } });
	t.after(() => { events.session_shutdown({ reason: "quit" }); delete globalThis[Symbol.for("dotfiles.pi.hear")]; });
	editor.setAutocompleteProvider(provider);
	editor.onSubmit = t.mock.fn();
	editor.handleInput("i");
	return { editor, provider, type: async text => { for (const key of text) editor.handleInput(key); await tick(); } };
}

test("a slash opens live commands on later lines and after prose, without submitting the draft", async t => {
	const { editor, type } = prompt(t);
	editor.setText("first line\n");
	await type("/");
	assert.equal(editor.isShowingAutocomplete(), true);
	await type("skill:rev");
	await type("\r");
	assert.equal(editor.getText(), "first line\n/skill:review ");
	assert.equal(editor.onSubmit.mock.callCount(), 0);

	editor.setText("explain  next");
	for (let i = 0; i < 5; i++) editor.handleInput("\x1b[D");
	await type("/mod");
	await type("\t");
	assert.equal(editor.getText(), "explain /model next");
	assert.equal(editor.getCursor().col, "explain /model ".length);
});

test("double slash uses the session directory, filters, and inserts a usable path", async t => {
	const { editor, type } = prompt(t);
	await type("/");
	await type("/");
	assert.equal(editor.isShowingAutocomplete(), true);
	await type("\r"); // folders first; don't submit even at the start of the prompt
	assert.equal(editor.getText(), "./docs/");
	assert.equal(editor.onSubmit.mock.callCount(), 0);
	assert.equal(editor.isShowingAutocomplete(), true);
	assert.ok(editor.render(48).some(row => row.includes("how to/")));
	await type("\t"); // one choice per level, including folders with spaces
	assert.equal(editor.getText(), '"./docs/how to/"');
	assert.equal(editor.isShowingAutocomplete(), true);
	await type("two");
	await type("\r");
	assert.equal(editor.getText(), '"./docs/how to/two words.md"');
	assert.equal(editor.isShowingAutocomplete(), false);
	assert.equal(editor.onSubmit.mock.callCount(), 0);
	editor.setText("first\nsee ");
	await type("//rea");
	await type("\r");
	assert.equal(editor.getText(), "first\nsee ./README.md");
	assert.equal(editor.onSubmit.mock.callCount(), 0);
});

test("opening a folder keeps the picker and prompt in place until its children are ready", async t => {
	const { editor, provider, type } = prompt(t);
	editor.focused = true;
	await type("//");
	const before = editor.render(48);
	const cursorRow = rows => rows.findIndex(row => row.includes(CURSOR_MARKER));
	const checkFrame = (name, width = 48) => {
		const rows = editor.render(width);
		assert.equal(rows.length, before.length);
		assert.equal(cursorRow(rows), cursorRow(before));
		assert.ok(rows.every(row => visibleWidth(row) === width));
		assert.ok(rows.some(row => row.includes(name)));
	};
	const gate = Promise.withResolvers();
	const get = provider.getSuggestions.bind(provider);
	provider.getSuggestions = async (...args) => { await gate.promise; return get(...args); };
	editor.handleInput("\t");
	checkFrame("README.md"); // the immediate keypress frame, before the lookup even starts
	await tick();
	checkFrame("README.md", 32); // lookup still pending, even across a resize
	assert.equal(editor.capturesViewportInput, true);
	editor.handleInput("\r"); // the painted parent must not accept another pick or submit
	editor.handleMouse({ type: "click", button: "left", x: 2, y: 2, width: 32 });
	assert.equal(editor.onSubmit.mock.callCount(), 0);
	assert.equal(editor.getText(), "./docs/");
	gate.resolve();
	await tick();
	checkFrame("how to/");
	assert.ok(!editor.render(48).some(row => row.includes("README.md")));
});

test("an empty directory or Escape releases the retained picker", async t => {
	const { editor, provider, type } = prompt(t);
	const get = provider.getSuggestions.bind(provider);
	for (const cancel of [false, true]) {
		editor.setText("");
		const closed = editor.render(48).length;
		await type("//");
		const open = editor.render(48).length;
		const gate = Promise.withResolvers();
		provider.getSuggestions = async (...args) => { await gate.promise; return cancel ? get(...args) : null; };
		editor.handleInput("\r");
		await tick();
		assert.equal(editor.render(48).length, open);
		if (cancel) {
			editor.handleInput("\x1b");
			assert.equal(editor.render(48).length, closed);
		}
		gate.resolve();
		await tick();
		assert.equal(editor.render(48).length, closed);
		assert.equal(editor.getText(), "./docs/");
		provider.getSuggestions = get;
	}
});

test("commands and file references are colored in the input, including across wraps, without changing the text or cursor", async t => {
	const { editor, type } = prompt(t);
	const key = Symbol.for("@earendil-works/pi-coding-agent:theme"), previous = globalThis[key];
	const theme = { fg: (color, s) => `\x1b[${color === "accent" ? 33 : 34}m${s}\x1b[39m` };
	globalThis[key] = theme;
	t.after(() => { if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous; });
	editor.focused = true;
	const input = '界 /model //src/file "./docs/two words.md" https://site/a src/a';
	editor.setText(input);
	const row = editor.render(80)[1];
	assert.ok(row.includes(theme.fg("accent", "/model")));
	assert.ok(row.includes(theme.fg("mdLink", "//src/file")));
	assert.ok(row.includes(theme.fg("mdLink", '"./docs/two words.md"')));
	assert.ok(row.includes(" https://site/a src/a"));
	assert.equal(editor.getText(), input);
	editor.setText("look\n");
	await type("//re");
	assert.ok(editor.render(48).some(line => line.includes(theme.fg("mdLink", "//re") + CURSOR_MARKER)));
	await type("\t");
	assert.ok(editor.render(48).some(line => line.includes(theme.fg("mdLink", "./README.md"))));
	editor.handleInput("\x1b[D");
	const wrapped = editor.render(8);
	assert.ok(wrapped.every(line => visibleWidth(line) === 8));
	assert.ok(wrapped.some(line => line.includes(theme.fg("mdLink", "./READM"))));
	assert.ok(wrapped.some(line => line.includes(theme.fg("mdLink", `E.m${CURSOR_MARKER}\x1b_pi:fc\x07d`))));
	assert.equal(editor.getText(), "look\n./README.md");
});

test("ordinary slashes stay quiet; first-line commands and arguments keep pi's behavior", async t => {
	const { editor, type } = prompt(t);
	for (const text of ["https://example.org", "src/docs", "8/2"]) {
		editor.setText("another line\n");
		await type(text);
		assert.equal(editor.isShowingAutocomplete(), false);
	}
	editor.setText("");
	await type("/mod");
	await type("\r");
	assert.equal(editor.onSubmit.mock.calls[0].arguments[0], "/model");
	editor.setText("/model ");
	await type("l");
	await type("\t");
	assert.equal(editor.getText(), "/model local");
	editor.setText("example\n");
	await type("/");
	editor.handleInput("\x1b");
	assert.equal(editor.isShowingAutocomplete(), false);
	assert.equal(editor.getText(), "example\n/");
});
