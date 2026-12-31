import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { CombinedAutocompleteProvider, getCapabilities, getOsc8LinkAtColumn, setCapabilities, stripTerminalSequences as plain, visibleWidth } from "@earendil-works/pi-tui";
import { pathToFileURL } from "node:url";
import { messageFiles } from "../extensions/lib/file-chips.ts";
import modal from "../extensions/modal-editor.ts";

function prompt(t, fd) {
	const cwd = mkdtempSync(join(tmpdir(), "pi-slash-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	mkdirSync(join(cwd, "docs"));
	mkdirSync(join(cwd, "docs", "how to"));
	writeFileSync(join(cwd, "docs", "how to", "two words.md"), "");
	writeFileSync(join(cwd, "README.md"), "");
	const provider = new CombinedAutocompleteProvider([
		{ name: "model", getArgumentCompletions: () => [{ label: "local", value: "local" }] }, { name: "skill:review" },
	], cwd, fd);
	let editor;
	const events = {};
	modal({ registerCommand() {}, on: (name, fn) => events[name] = fn });
	const selectList = Object.fromEntries(["selectedPrefix", "selectedText", "description", "scrollInfo", "noMatch"].map(key => [key, s => s]));
	const caps = getCapabilities();
	setCapabilities({ ...caps, hyperlinks: true });
	t.after(() => setCapabilities(caps));
	events.session_start({}, { cwd, ui: { setEditorComponent: make => {
		editor = make({ requestRender() {}, terminal: { rows: 24 } }, { borderColor: s => s, selectList }, { matches: () => false });
	} } });
	t.after(() => { events.session_shutdown({ reason: "quit" }); delete globalThis[Symbol.for("dotfiles.pi.hear")]; });
	editor.setAutocompleteProvider(provider);
	editor.onSubmit = t.mock.fn();
	editor.handleInput("i");
	return { editor, provider, cwd, type: async text => { for (const key of text) editor.handleInput(key); await tick(); } };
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

test("file completion links the name but keeps the selected path for edits and submission", async t => {
	const { editor, cwd, type } = prompt(t);
	await type("see //READ");
	await type("\t");
	const row = editor.render(54)[1];
	assert.equal(plain(row).trim(), "❯ see [../README.md]");
	assert.equal(getOsc8LinkAtColumn(row, 7), pathToFileURL(join(cwd, "README.md")).href);
	assert.equal(editor.getExpandedText(), "see ./README.md");
	editor.handleInput("\x1b[D");
	assert.equal(plain(editor.render(54)[1]).trim(), "❯ see ./README.md");
	editor.handleInput("\x1b[C");
	await type("\r");
	assert.equal(editor.onSubmit.mock.calls[0].arguments[0], "see ./README.md");
	assert.match(messageFiles("see ./README.md"), /\[\.\.\/README\.md\]/);
});

test("@ search drops only the trigger, even for a path that starts with @", async t => {
	const { editor, provider, type } = prompt(t);
	const trigger = "insertCompletion" in editor ? { trigger: "@" } : {};
	provider.getSuggestions = async () => ({ prefix: "@t", items: [{ value: "@@types/tool.ts", label: "tool.ts", ...trigger }] });
	await type("@t");
	await type("\t");
	assert.equal(plain(editor.render(45)[1]).trim(), "❯ [../tool.ts]");
	await type("\r");
	assert.equal(editor.onSubmit.mock.calls[0].arguments[0], "@types/tool.ts");
});

test("@ directory search descends without submitting or retaining the trigger", { skip: !existsSync("/usr/bin/fd") }, async t => {
	const { editor, type } = prompt(t, "/usr/bin/fd");
	await type("@doc");
	await t.waitFor(() => assert.ok(editor.isShowingAutocomplete()));
	await type("\r");
	assert.equal(editor.getText(), "docs/");
	await editor.autocompleteRequestTask;
	assert.ok(editor.isShowingAutocomplete());
	await type("\r");
	assert.equal(editor.onSubmit.mock.callCount(), 0);
	assert.equal(editor.getText(), '"docs/how to/"');
});

test("clipboard prose and repeated spellings outside an attachment stay literal", t => {
	const { editor } = prompt(t);
	const prose = "/tmp/a.txt then open /tmp/b.txt";
	editor.insertTextAtCursor(prose);
	assert.equal(plain(editor.render(60)[1]).trim(), "❯ " + prose);
	editor.setText("");
	editor.insertTextAtCursor("/tmp/foo.png");
	editor.insertTextAtCursor(" literal /tmp/foo.png");
	assert.equal(plain(editor.render(60)[1]).trim(), "❯ [Image #1] literal /tmp/foo.png");
	editor.handleInput("\r");
	editor.setText("not a link /tmp/foo.png");
	assert.equal(plain(editor.render(60)[1]).trim(), "❯ not a link /tmp/foo.png");
});

test("drops and clipboard lists share numbered links, preserving quotes, spaces and real paths", t => {
	const { editor, cwd } = prompt(t);
	const file = join(cwd, "read me.md");
	writeFileSync(file, "");
	editor.setText("check");
	editor.handleInput("\x1b[200~'/tmp/one #1.png' \x1b[201~");
	editor.insertTextAtCursor(`${file}\n/tmp/photo.JPG`);
	const raw = `check '/tmp/one #1.png' ${file}\n/tmp/photo.JPG`;
	const rows = editor.render(60);
	assert.equal(plain(rows[1]).trim(), "❯ check [Image #1] [../read me.md]");
	assert.equal(plain(rows[2]).trim(), "[Image #2]");
	assert.equal(getOsc8LinkAtColumn(rows[1], 9), "file:///tmp/one%20%231.png");
	assert.equal(getOsc8LinkAtColumn(rows[1], 23), pathToFileURL(file).href);
	assert.equal(editor.getText(), raw);
	editor.handleMouse({ type: "click", button: "left", x: 18, y: 1, width: 60, height: 4 });
	assert.deepEqual(editor.getCursor(), { line: 0, col: "check '/tmp/one #1.png'".length });
	assert.ok(editor.render(14).every(row => visibleWidth(row) <= 14));
	editor.handleInput("\r");
	assert.equal(editor.onSubmit.mock.calls[0].arguments[0], raw);
	assert.match(messageFiles("/tmp/old.png '/tmp/name x.jpg'"), /Image #1.*Image #2/);
	assert.equal(messageFiles("```\n/tmp/old.png\n```"), "```\n/tmp/old.png\n```");
	editor.insertTextAtCursor("/tmp/a.md\n/tmp/b.md");
	editor.handleInput("\x1f"); // Pi's undo
	assert.equal(editor.getText(), "");
});

test("shelled paths, prose and literal labels are not rewritten", t => {
	const { editor } = prompt(t);
	editor.setText("!cat ");
	editor.handleInput("\x1b[200~/tmp/x.md\x1b[201~");
	assert.equal(plain(editor.render(50)[1]).trim(), "! cat /tmp/x.md");
	editor.setText("");
	editor.handleInput("\x1b[200~/tmp/x.md is [../other.md]\x1b[201~");
	assert.equal(plain(editor.render(50)[1]).trim(), "❯ /tmp/x.md is [../other.md]");
});
