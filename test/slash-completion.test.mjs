import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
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
