import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Container, CURSOR_MARKER, ScrollView, stripTerminalSequences as plain, TuiAltScreen, visibleWidth, VStack } from "@earendil-works/pi-tui";
import modal from "../extensions/modal-editor.ts";
import pinned from "../extensions/pinned-prompt.ts";
import welcome from "../extensions/welcome.ts";
import { USER_HEAD } from "../extensions/lib/live.ts";
import { Chat } from "../extensions/lib/chat.ts";
import { CHECK_DRAFTS } from "../extensions/lib/draft-box.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";
import { BODY_MARK, CODE_MARK, GLUED, Reader, SKIP_MARK } from "../extensions/lib/reader.ts";
import { Notes } from "../extensions/lib/notes.ts";
import { MessageBody } from "../extensions/lib/message-body.ts";

const identity = s => s;
const markdown = { codeBlock: identity, codeBlockBorder: identity };
const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: identity, inverse: identity };
const keys = { matches: (data, id) => ({ "tui.select.cancel": "\x1b", "app.interrupt": "\x1b", "app.message.followUp": "\x14", "app.exit": "\x04", "tui.select.confirm": "\r", "tui.select.down": "\x1b[B", "tui.select.up": "\x1b[A" })[id] === data };

function setup(t, vim = true, api = {}, context = {}, fullscreen) {
	let popup, editor;
	const tui = fullscreen ?? { terminal: { rows: 60, write() {} }, applySearchHighlights: lines => lines, requestRender() {}, setShowHardwareCursor() {}, showOverlay(editor, options) { popup = editor; popup.options = options; editor.focused = true; return { hide() { popup = undefined; } }; } };
	const events = {};
	modal({ on(name, fn) {
		const previous = events[name];
		events[name] = (...args) => { previous?.(...args); return fn(...args); };
	}, registerCommand() {}, ...api });
	const themeKey = Symbol.for("@earendil-works/pi-coding-agent:theme");
	globalThis[themeKey] = theme;
	const ctx = { ...context, ui: { ...context.ui, setEditorComponent: factory => {
		editor = factory(tui, { borderColor: identity }, keys);
		editor.onSubmit = context.onSubmit;
	} } };
	events.session_start({}, ctx);
	t.after(() => { events.session_shutdown({ reason: "quit" }); delete globalThis[themeKey]; });
	const chat = new Chat(), drafts = new Map(), sent = [], copied = [];
	const open = (saved = drafts) => {
		const screen = new ChatScreen(tui, theme, keys, { read: () => chat, marks: () => ({}), mark() {}, say: (...args) => sent.push(args), unblock: (...args) => sent.push(["unblock", ...args]), copy: text => copied.push(text) }, "Project", () => {}, markdown, undefined, saved,
			vim ? globalThis[Symbol.for("dotfiles.pi.vim-box")](tui) : undefined);
		screen.focused = true;
		screen.handleInput("\x0c"); // Ctrl+L: enter #main.
		return screen;
	};
	return { screen: open(), open, chat, drafts, sent, copied, popup: () => popup, editor, events, tui, ctx };
}

test("welcome, reader and pin share a single live paint across reloads and renderer swaps", t => {
	let searches = 0, overlay;
	const fullscreen = () => ({
		terminal: { rows: 20, write() {} }, requestRender() {},
		applySearchHighlights(lines) { searches++; return lines.map(line => line.replace("match", "found")); },
		showOverlay(row) { overlay = row; return { hide() { overlay = undefined; } }; },
	});
	let renderer = fullscreen();
	const tui = new Proxy({}, {
		get: (_, key) => renderer[key],
		set: (_, key, value) => Reflect.set(renderer, key, value),
		has: (_, key) => key in renderer,
	});
	const { editor, events, ctx: editorContext } = setup(t, true, {}, {}, tui);
	const firstHook = renderer.applySearchHighlights;
	const view = { scrollTop: 0, viewportHeight: 6 };
	const root = { rect: { x: 0, y: 0, width: 40, height: 6 }, scrollView: view, scrollContentLines: [] };
	const paint = () => renderer.applySearchHighlights([BODY_MARK + GLUED + "match" + SKIP_MARK, "", "", "", "", ""], { primaryScrollView: view, root });
	const widgets = {}, ctx = { mode: "tui", hasUI: true, sessionManager: { getBranch: () => [] }, ui: {
		getEditorText: () => "", setWidget: (key, make) => widgets[key] = make(tui),
	} };
	const start = extension => {
		const events = {};
		extension({ on: (name, fn) => events[name] = fn });
		events.session_start({}, ctx);
		return events.session_shutdown;
	};
	const dismiss = start(welcome), unpin = start(pinned);
	assert.equal(renderer.applySearchHighlights, firstHook);
	assert.equal(paint()[2].trim(), "pi");
	const invalidate = () => { for (const widget of Object.values(widgets)) widget.invalidate(); editor.invalidate(); };
	renderer = {};
	invalidate();
	assert.equal(renderer.applySearchHighlights, undefined);
	renderer = fullscreen();
	invalidate();
	const nextHook = renderer.applySearchHighlights;
	assert.equal(paint()[2].trim(), "pi");
	view.scrollTop = 2;
	root.scrollContentLines = [USER_HEAD, "Question\x1b]133;B\x07", "match"];
	assert.equal(paint()[0], "found");
	assert.match(overlay.render(40)[0], /Question/);
	widgets["pinned-prompt"].dispose();
	assert.equal(overlay, undefined);
	unpin(); dismiss();
	events.session_shutdown({ reason: "reload" });
	invalidate();
	assert.equal(paint()[0], "found", "existing rows stay clean while extensions reload");
	assert.equal(overlay, undefined);
	events.session_start({}, editorContext);
	const stop = start(pinned);
	assert.equal(renderer.applySearchHighlights, nextHook);
	assert.equal(paint()[0], "found");
	assert.ok(overlay);
	assert.equal(searches, 5);
	stop();
});

test("the main prompt switches from ❯ to a green shell marker without changing the draft", t => {
	const { editor } = setup(t);
	const key = Symbol.for("@earendil-works/pi-coding-agent:theme");
	globalThis[key] = { ...theme, fg: (name, s) => name === "bashMode" ? `\x1b[32m${s}\x1b[39m` : s };
	editor.focused = true;
	editor.setPaddingX(0);
	const draw = (width = 60) => editor.render(width);
	const row = () => plain(draw()[1]).trimEnd();
	const cursor = () => visibleWidth(draw()[1].split(CURSOR_MARKER)[0]);
	assert.equal(row(), "❯");
	assert.equal(cursor(), 2);
	editor.handleInput("i");
	editor.handleInput("!");
	assert.equal(row(), "!");
	assert.equal(cursor(), 2);
	assert.ok(draw().every(line => line.includes("\x1b[32m")));
	editor.handleInput("\x7f");
	assert.equal(row(), "❯");
	assert.ok(draw().every(line => !line.includes("\x1b[32m")));
	let submitted;
	editor.onSubmit = text => submitted = text;
	for (const prefix of ["!", "!!"]) {
		editor.setText(prefix + "echo 界");
		assert.equal(row(), prefix + " echo 界");
		assert.equal(cursor(), visibleWidth(row()));
		editor.handleMouse({ type: "click", button: "left", x: prefix.length + 1, y: 1, width: 60, height: 3 });
		assert.equal(editor.getCursor().col, prefix.length);
		for (let x = prefix.length - 1; x >= 0; x--) {
			editor.handleMouse({ type: "click", button: "left", x, y: 1, width: 60, height: 3 });
			assert.equal(cursor(), x);
			assert.equal(row(), prefix + " echo 界");
		}
		editor.handleInput("\r");
		assert.equal(submitted, prefix + "echo 界");
	}
	editor.setText("hello!\nsecond line");
	assert.equal(row(), "❯ hello!");
	assert.equal(plain(draw()[2]).trimEnd(), "  second line");
	for (const width of [6, 11, 40]) assert.ok(draw(width).every(line => visibleWidth(line) <= width));
	editor.handleInput("\r");
	assert.equal(submitted, "hello!\nsecond line");
});

test("Backspace clears the command before leaving shell mode, including after Escape", t => {
	const { editor } = setup(t);
	editor.focused = true;
	const prompt = () => plain(editor.render(40)[1]).trimEnd();
	editor.handleInput("!"); // Start from Vim normal mode.
	assert.equal(prompt(), "!");
	editor.handleInput("x");
	assert.equal(prompt(), "! x");
	editor.handleInput("\x7f");
	assert.equal(prompt(), "!");
	editor.handleInput("\x7f");
	assert.equal(prompt(), "❯");
	assert.equal(editor.getText(), "");
	editor.handleInput("!");
	editor.handleInput("!");
	editor.handleInput("\x1b");
	editor.handleInput("\x7f");
	assert.equal(prompt(), "!");
	editor.handleInput("\x7f");
	assert.equal(prompt(), "❯");
	assert.equal(editor.getText(), "");
	editor.handleInput("!");
	editor.handleInput("\x1b[D");
	editor.handleInput("\x7f");
	assert.equal(prompt(), "❯");
});

test("prompt padding leaves room for wide characters in narrow panes", t => {
	const { editor } = setup(t);
	for (const text of ["界", "!界", "!!界"]) {
		editor.setText(text);
		for (const width of [3, 4, 5, 6, 7, 8, 40]) {
			const rows = editor.render(width);
			assert.ok(rows.every(row => visibleWidth(row) <= width));
			assert.ok(plain(rows.join("")).includes("界"));
		}
	}
});

function shellPrompt(t, onSubmit) {
	const sessionManager = SessionManager.inMemory();
	const sendMessage = t.mock.fn();
	const record = (command, extra) => sessionManager.appendMessage({ role: "bashExecution", command, output: "test output", cancelled: false, exitCode: 0, timestamp: Date.now(), ...extra });
	const setupResult = setup(t, true, { sendMessage }, { sessionManager, isIdle: () => true, hasPendingMessages: () => false, onSubmit: text => onSubmit(text, record) });
	return { ...setupResult, sendMessage, record };
}

test("! waits for Pi's recorded result and continues once without resending the output or touching a new draft", async t => {
	const { promise, resolve } = Promise.withResolvers();
	const { editor, sendMessage } = shellPrompt(t, async (text, record) => {
		await promise;
		record(text.slice(1).trim(), { exitCode: 1 });
	});
	editor.setText("! check");
	editor.handleInput("\r");
	assert.equal(sendMessage.mock.callCount(), 0);
	editor.setText("draft for later");
	resolve();
	await new Promise(setImmediate);
	assert.equal(sendMessage.mock.callCount(), 1);
	const [message, options] = sendMessage.mock.calls[0].arguments;
	assert.equal(options.triggerTurn, true);
	assert.equal(message.display, false);
	assert.match(message.content, /continue/i);
	assert.doesNotMatch(message.content, /test output/);
	assert.equal(editor.getText(), "draft for later");
});

test("private, cancelled, rejected and stale submissions never auto-continue", async t => {
	const { editor, events, record, sendMessage } = shellPrompt(t, (text, append) => {
		if (text === "!!private") append("private", { excludeFromContext: true });
		if (text === "!stop") append("stop", { cancelled: true });
		if (text === "!old") append("old");
	});
	record("same");
	for (const text of ["!same", "!!private", "!stop", "message", "!", "!!"]) await editor.onSubmit(text);
	const stale = editor.onSubmit("!old");
	events.session_shutdown({ reason: "reload" });
	await stale;
	assert.equal(sendMessage.mock.callCount(), 0);
});

test("shell results held behind a running turn trigger one follow-up after Pi saves them, never after an abort", async t => {
	const { editor, events, ctx, record, sendMessage } = shellPrompt(t, () => {});
	ctx.isIdle = () => false;
	await editor.onSubmit("!first");
	await editor.onSubmit("!second");
	assert.equal(sendMessage.mock.callCount(), 0);
	record("first");
	record("second");
	ctx.isIdle = () => true;
	events.agent_settled({ aborted: false }, ctx);
	events.agent_settled({ aborted: false }, ctx);
	assert.equal(sendMessage.mock.callCount(), 1);
	ctx.isIdle = () => false;
	await editor.onSubmit("!later");
	record("later");
	ctx.isIdle = () => true;
	events.agent_settled({ aborted: true }, ctx);
	events.agent_settled({ aborted: false }, ctx);
	assert.equal(sendMessage.mock.callCount(), 1);
});

test("a run that already includes the shell result needs no extra turn", async t => {
	const { editor, events, ctx, sendMessage } = shellPrompt(t, (_, record) => record("during-setup"));
	ctx.isIdle = () => false;
	await editor.onSubmit("!during-setup");
	events.agent_start?.({}, ctx);
	ctx.isIdle = () => true;
	events.agent_settled({ aborted: false }, ctx);
	assert.equal(sendMessage.mock.callCount(), 0);
});

test("only an active typing prompt lights both edges", t => {
	const { editor } = setup(t);
	editor.focused = true;
	editor.borderColor = s => `\x1b[32m${s}\x1b[39m`;
	const edges = () => { const rows = editor.render(60); return [rows[0], rows.at(-1)].map(row => row.includes("\x1b[32m")); };
	assert.deepEqual(edges(), [false, false]);
	editor.handleInput("i");
	assert.deepEqual(edges(), [true, true]);
	editor.focused = false;
	assert.deepEqual(edges(), [false, false]);
});

test("reading selects both ways across messages; Escape, copy and comment clear just the range", t => {
	const { tui, editor, popup, copied } = setup(t);
	const view = { scrollTop: 0, viewportHeight: 10, scrollTo() {} };
	const rows = [BODY_MARK + "First sentence. Second sentence.", "tool", BODY_MARK + "Third sentence. Fourth sentence."];
	tui.getPrimaryScrollView = () => view;
	tui.currentLayout = { root: { scrollView: view, scrollContentLines: rows } };
	tui.copyTextToClipboard = text => copied.push(text);
	const type = keys => { for (const key of keys) editor.handleInput(key); };
	type("ggv2]yyV[\x1by");
	assert.deepEqual(copied, ["First sentence. Second sentence. Third sentence.", "Third sentence.", "Second sentence."]);
	type("]v[c");
	const note = popup().note;
	assert.equal(note.quote, "Second sentence. Third sentence.");
	popup().setText("Compare these"); popup().handleInput("\r");
	type("yc");
	assert.equal(copied.at(-1), "Second sentence.");
	assert.equal(popup().note, note);
	popup().handleInput("\r");
	type("\x1b");
	let prompt;
	editor.onSubmit = text => { prompt = text; };
	type("\r");
	assert.equal(prompt, 'Notes on what you wrote:\n\n[1] "Second sentence. Third sentence."\nCompare these');
});

function conversation(t, rows, width = 80, top = 0, height = rows.length - top) {
	const { tui, editor, popup, copied } = setup(t);
	editor.focused = true;
	const view = { scrollTop: top, viewportHeight: height, scrollTo(row) { this.scrollTop = row; } };
	const rect = { x: 0, y: 0, width, height };
	tui.currentLayout = { primaryScrollView: view, root: { rect, scrollView: view, scrollContentLines: rows } };
	tui.copyTextToClipboard = text => copied.push(text);
	const type = keys => { for (const key of keys) editor.handleInput(key); };
	const paint = () => tui.applySearchHighlights([...rows.slice(view.scrollTop, view.scrollTop + height), ...editor.render(width)], tui.currentLayout);
	return { editor, copied, popup, type, paint, view };
}

function fullscreen(t, height = 10) {
	const tui = new TuiAltScreen({ columns: 80, rows: height + 5, write() {}, hideCursor() {}, showCursor() {} });
	tui.requestRender = tui.requestViewRender = () => {};
	const { editor } = setup(t, true, {}, {}, tui);
	tui.setFocus(editor);
	const rows = Array.from({ length: 30 }, (_, i) => BODY_MARK + `Message ${i}.`);
	const view = tui.getPrimaryScrollView(), rect = { x: 0, y: 0, width: 80, height };
	view.updateLayout(rows.length, rect.height, () => {});
	tui.currentLayout = { primaryScrollView: view, root: { rect, clip: rect, children: [], component: view, scrollView: view, scrollContentLines: rows } };
	const key = data => tui.handleTerminalInput(data);
	const wheel = button => key(`\x1b[<${button};2;2M`);
	const type = keys => { for (const ch of keys) key(ch); };
	const copied = [];
	tui.copyTextToClipboard = text => copied.push(text);
	return { view, editor, key, type, wheel, copied };
}

test("wheeling the reader off either edge returns to normal without losing the draft or reviving the selection", t => {
	const { view, editor, type, wheel } = fullscreen(t, 5);
	type("idraft\x1b0l");
	const cursor = editor.getCursor();
	type("[v");
	wheel(64);
	assert.match(plain(editor.modeLabel()), /REVIEW/);
	wheel(64);
	assert.match(plain(editor.modeLabel()), /REVIEW/);
	wheel(64);
	assert.match(plain(editor.modeLabel()), /NORMAL/);
	for (let i = 0; i < 4; i++) wheel(65);
	assert.equal(view.scrollTop, 25);
	assert.match(plain(editor.modeLabel()), /NORMAL/);
	assert.equal(editor.getText(), "draft");
	assert.deepEqual(editor.getCursor(), cursor);
	type("[gg");
	assert.match(plain(editor.modeLabel()), /REVIEW/);
	wheel(65);
	assert.match(plain(editor.modeLabel()), /NORMAL/);
});

test("wheeling past the old cursor during an f jump keeps search, not the hidden selection", t => {
	const { editor, type, wheel } = fullscreen(t);
	type("jvf");
	wheel(72);
	assert.match(plain(editor.modeLabel()), /SEARCH/);
	type("\x1b");
	assert.match(plain(editor.modeLabel()), /NORMAL/);
});

test("scrolling during a comment leaves the original passage and the comment intact", t => {
	const { editor, key, type, wheel, copied, view } = fullscreen(t);
	type("jcquestion");
	for (let i = 0; i < 3; i++) wheel(72); // Alt+wheel up
	assert.ok(view.scrollTop + view.viewportHeight <= 25);
	key("\r");
	assert.match(plain(editor.modeLabel()), /REVIEW/);
	type("y");
	assert.deepEqual(copied, ["Message 25."]);
	let submitted;
	editor.onSubmit = text => { submitted = text; };
	type("\x1b\r");
	assert.equal(submitted, 'Notes on what you wrote:\n\n[1] "Message 25."\nquestion');
});

test("new output cannot pull the viewport away from the reader, even at the bottom", t => {
	const { view, type, wheel } = fullscreen(t);
	type("j");
	assert.equal(view.isFollowingEnd, false);
	wheel(64); wheel(65);
	view.updateLayout(60, 10, () => {});
	assert.equal(view.scrollTop, 20);
});

test("leaving reading resumes follow at the bottom but preserves manual scrollback", t => {
	const { view, type } = fullscreen(t);
	type("j\x1b");
	view.updateLayout(36, 10, () => {});
	assert.equal(view.scrollTop, 26);
	view.scrollTo(5);
	type("j\x1b");
	view.updateLayout(42, 10, () => {});
	assert.equal(view.scrollTop, 5);
});

test("a whitespace-only prompt allows reading; prompt-only motions leave reading even without a draft", t => {
	const { editor, type } = fullscreen(t);
	type("i  \x1bj");
	assert.match(plain(editor.modeLabel()), /REVIEW/);
	type("\x1b");
	assert.equal(editor.getText(), "  ");
	editor.setText("");
	type("jb");
	assert.match(plain(editor.modeLabel()), /NORMAL/);
});

test("Page Up/Down and Ctrl+B/F move the reading cursor with the page, retaining four rows of context", t => {
	const { view, type, key, copied } = fullscreen(t);
	type("jy");
	key("\x1b[5~"); type("y");
	key("\x1b[6~"); type("y");
	type("\x02y\x06y");
	assert.deepEqual(copied, [25, 19, 25, 19, 25].map(i => `Message ${i}.`));
	assert.equal(view.scrollTop, 20);
});

test("resizing preserves the reader's letter, with or without a visual selection", () => {
	const wide = [BODY_MARK + "One. A second sentence goes on. Third."];
	const narrow = [BODY_MARK + "One. A second", BODY_MARK + "sentence goes", BODY_MARK + "on. Third."];
	for (const selecting of [false, true]) {
		const reader = new Reader();
		reader.move(wide, "gg");
		if (selecting) reader.visual(wide);
		reader.move(wide, "]");
		reader.move(wide, "l", 11);
		assert.deepEqual(reader.cursor, { row: 0, col: 16 });
		reader.paint(narrow.map(plain), narrow, { rect: { x: 0, y: 0, width: 15, height: 3 } }, 0, theme);
		assert.deepEqual(reader.cursor, { row: 1, col: 2 });
		reader.text(wide);
		assert.deepEqual(reader.cursor, { row: 0, col: 16 });
	}
});

test("widening a table keeps the reader on the right cell, even with identical values", () => {
	const reader = new Reader();
	reader.move([BODY_MARK + "│ OK │ OK │"], "G");
	const wide = [BODY_MARK + "│ OK         │ OK │"];
	assert.equal(reader.text(wide), "OK");
	assert.deepEqual(reader.cursor, { row: 0, col: 15 });
});

test("f jumps only within visible passages, preserving the draft and the previous reading range on Escape", t => {
	const rows = [BODY_MARK + "z hidden", "z tool", SKIP_MARK + BODY_MARK + "z badge", BODY_MARK + "界xx. Last z.", "", BODY_MARK + "z hidden"];
	const { editor, type, paint, copied, popup } = conversation(t, rows, 80, 1, 3);
	type("iabcdef\x1b0dfc");
	assert.equal(editor.getText(), "def");
	const cursor = editor.getCursor();
	type("f");
	assert.match(plain(paint().join("")), /Type a character.*SEARCH/);
	type("x");
	assert.equal(plain(paint()[2]), "界as. Last z.");
	assert.match(paint()[2], /\x1b\[1;4ma/);
	assert.ok(!paint().join("").includes(CURSOR_MARKER));
	type("s");
	assert.equal(plain(paint()[2].split(CURSOR_MARKER)[0]), "界x");
	assert.match(plain(paint().at(-1)), /REVIEW/);
	type("v]fx\x1by");
	assert.equal(copied.at(-1), "界xx. Last z.");
	type("fQ");
	assert.match(plain(paint().join("")), /No match for ‘Q’/);
	type("zc");
	assert.equal(popup().note.quote, "Last z.");
	popup().handleInput("\x04");
	type("\x1b");
	assert.equal(editor.getText(), "def");
	assert.deepEqual(editor.getCursor(), cursor);
});

test("f remains a Vim motion outside fullscreen, after a count and in a prompt selection", t => {
	const { editor, tui } = setup(t);
	const type = keys => { for (const key of keys) editor.handleInput(key); };
	type("iabcabc\x1b0fc");
	assert.equal(editor.getCursor().col, 2);
	const view = { scrollTop: 0, viewportHeight: 1 };
	tui.currentLayout = { primaryScrollView: view, root: { rect: { x: 0, y: 0, width: 60, height: 1 }, scrollView: view, scrollContentLines: [BODY_MARK + "ccc"] } };
	type("02fc");
	assert.equal(editor.getCursor().col, 5);
	type("0vfcd");
	assert.equal(editor.getText(), "abc");
});

test("jump labels stay put, page through dense rows and back up one step at a time", t => {
	const { paint, type } = conversation(t, [BODY_MARK + "x".repeat(52)]);
	type("fx");
	assert.match(plain(paint()[0]), /^aaasadaf/);
	assert.match(plain(paint().join("")), /Tab: more labels \(1\/2\)/);
	type("a");
	assert.match(plain(paint()[0]), /^aaasadaf.*am$/);
	type("\x7f\x7f");
	assert.match(plain(paint().join("")), /Type a character/);
	type("x\t");
	const last = plain(paint()[0]).indexOf("sm");
	assert.ok(last > 0);
	type("s");
	assert.equal(plain(paint()[0]).indexOf("sm"), last);
	type("\x7fsm");
	assert.equal(visibleWidth(paint()[0].split(CURSOR_MARKER)[0]), 51);
});

test("wide glyphs and changing viewports keep jump labels aligned", t => {
	const { paint, type, view } = conversation(t, [BODY_MARK + "界界 tail", BODY_MARK + "🙂🙂 next"], 60, 0, 1);
	type("f界");
	assert.equal(plain(paint()[0]), "a s  tail");
	view.scrollTop++;
	assert.equal(plain(paint()[0]), "🙂🙂 next");
	type("🙂s");
	assert.equal(plain(paint()[0].split(CURSOR_MARKER)[0]), "🙂");
});

test("/chat jumps in the current column without sending the draft or opening a thread", t => {
	const { screen, chat, copied, sent } = setup(t);
	chat.apply({ type: "message", id: 1, by: "alice", text: "First xray. Second xray." });
	screen.refresh();
	const render = () => plain(screen.render(120).join(""));
	render();
	for (const key of "idraft\x1bfx\t") screen.handleInput(key);
	assert.match(render(), /First aray\. Second sray\..*type a label.*SEARCH/);
	for (const key of "syfx\x1b") screen.handleInput(key);
	assert.deepEqual(copied, ["Second xray."]);
	assert.match(render(), /draft.*REVIEW/);
	for (const key of "\x1bf\r") screen.handleInput(key);
	assert.deepEqual(sent, []);
	assert.match(render(), /draft.*NORMAL/);
});

test("/chat reading uses the same range keys without leaving the channel on Escape", t => {
	const { screen, chat, popup, copied, sent } = setup(t);
	chat.apply({ type: "message", id: 1, by: "alice", text: "First. Second." });
	chat.apply({ type: "message", id: 2, by: "bob", text: "Third." });
	screen.refresh();
	screen.render(120);
	for (const key of "ggV]y]v[\x1byv]c") screen.handleInput(key);
	assert.deepEqual(copied, ["First. Second.", "Second."]);
	popup().setText("Compare"); popup().handleInput("\r");
	screen.handleInput("\x1b"); screen.handleInput("\r");
	assert.equal(sent[0][0], 'Notes on what you wrote:\n\n[1] "Second. Third."\nCompare');
});

const code = 'if (ok) {\n  send("a_name_that_wraps_in_the_narrow_box");\n\n  finish();\n}';

test("y copies the original whole code box, not another message's box or a flattened quote", t => {
	const { tui, editor, copied, popup } = setup(t);
	const document = new Container();
	const block = text => new MessageBody("```\n" + text + "\n```", theme, markdown, undefined, undefined, undefined, true);
	document.addChild(block("unrelated();"));
	const second = block(code);
	document.addChild(second);
	const view = new ScrollView(document);
	tui.copyTextToClipboard = text => copied.push(text);
	const draw = () => {
		const rows = document.render(28);
		view.updateLayout(rows.length, 6, () => {});
		tui.currentLayout = { primaryScrollView: view, root: { scrollView: view, scrollContentLines: rows } };
	};
	const type = keys => { for (const k of keys) editor.handleInput(k); };
	draw();
	type("gg}yy");
	assert.deepEqual(copied, [code, code]);
	type("gg}c");
	assert.equal(popup().note.quote, code.trim().replace(/\s+/g, " "));
	popup().handleInput("\x04");
	type("ggyvy");
	assert.deepEqual(copied.slice(-2), ["unrelated();", "unrelated();"]);
	second.updateText("```\nnext();\n  changed();\n```");
	draw(); type("gg}y");
	assert.equal(copied.at(-1), "next();\n  changed();");
	type("gg]yvy");
	assert.deepEqual(copied.slice(-2), ["next();", "next();"]);
});

test("whole code box copy in /chat preserves indentation and blank lines; visual copy stays a range", t => {
	const { screen, chat, copied } = setup(t);
	chat.apply({ type: "message", id: 1, by: "alice", text: "```\n" + code + "\n```" });
	screen.refresh(); screen.render(64);
	for (const key of "gg{yggv]y") screen.handleInput(key);
	assert.equal(copied[0], code);
	assert.ok(copied[1].startsWith("if (ok) { send("));
	assert.ok(!copied[1].includes("finish"));
});

test("only complete pending chips are clickable, including the space on each side of a two-digit label", () => {
	const reader = new Reader(), notes = new Notes(reader);
	const rows = Array.from({ length: 10 }, (_, i) => BODY_MARK + `Line ${i}.`);
	reader.move(rows, "gg");
	for (let i = 0; i < rows.length; i++) {
		notes.save(notes.open(rows), `Note ${i + 1}`);
		reader.move(rows, "j");
	}
	assert.ok(plain(notes.chipLine(theme, 41)).endsWith("  9   10 "));
	assert.equal(notes.chipAt(40)?.text, "Note 10");
	assert.equal(plain(notes.chipLine(theme, 6)), "  1 …");
	for (const x of [0, 4, 5, 40]) assert.equal(notes.chipAt(x), undefined);
	assert.equal(notes.chipAt(1)?.text, "Note 1");
	notes.markSent();
	assert.equal(notes.chipAt(1), undefined);
});

function commentScreen(t) {
	const rows = Array.from({ length: 30 }, (_, i) => BODY_MARK + `Line ${i}.`);
	const tui = new TuiAltScreen({ columns: 80, rows: 14, write() {}, hideCursor() {}, showCursor() {} });
	tui.requestRender = () => { tui.contentChanged = true; };
	tui.requestViewRender = () => {};
	tui.copyTextToClipboard = () => {};
	const { editor } = setup(t, true, {}, {}, tui);
	const view = new ScrollView({ render: () => rows, invalidate() {} }, { primary: true });
	tui.setLayoutRoot(new VStack([{ component: view, basis: 0, grow: 1 }, { component: editor }]));
	tui.setFocus(editor);
	tui.altScreenActive = true;
	tui.stopped = false;
	const key = data => { tui.handleTerminalInput(data); tui.doRender(); };
	const type = keys => { for (const k of keys) key(k); };
	tui.doRender();
	return { tui, view, editor, key, type };
}

test("scrolling keeps inline comment tags padded beside the transient scrollbar", t => {
	const { tui, view, type, key } = commentScreen(t);
	type("gg5jcnote\r\x1b");
	view.setScrollbar("auto");
	tui.doRender();
	const tagged = () => tui.previousScreen.map(plain).find(line => line.startsWith("Line 5."));
	assert.match(tagged(), /^Line 5\. 1 /);
	key("\x1b[<65;2;2M");
	assert.ok(view.scrollTop > 0);
	assert.match(tagged(), /^Line 5\. 1 .*?[│┃]$/);
});

test("clicking a prompt chip brings back its passage, edits in place and keeps the draft", t => {
	const { tui, view, editor, key, type } = commentScreen(t);
	type("ggc");
	const box = tui.overlayStack.at(-1);
	for (const columns of [80, 144, 52, 80]) {
		tui.terminal.columns = columns;
		tui.requestRender(); tui.doRender();
		assert.equal(box.options.col, 2);
		assert.equal(box.options.width, Math.min(64, tui.currentLayout.root.children[0].rect.width - 4));
	}
	type("first\rGclast\r\x1bidraft\x1b");
	assert.ok(view.scrollTop > 0);
	const click = (x, release = x) => {
		const row = view.viewportHeight + 1;
		key(`\x1b[<0;${x + 1};${row}M`);
		assert.equal(tui.getFocusedComponent(), editor);
		key(`\x1b[<0;${release + 1};${row}m`);
	};
	click(4); click(2, 5);
	assert.equal(tui.getFocusedComponent(), editor);
	click(2);
	assert.equal(tui.getFocusedComponent().getText(), "first");
	assert.equal(view.scrollTop, 0);
	tui.getFocusedComponent().setText("edited"); key("\r");
	click(6);
	assert.equal(tui.getFocusedComponent().getText(), "last");
	assert.ok(view.scrollTop <= 29 && view.scrollTop + view.viewportHeight > 29);
	key("\x04");
	let submitted;
	editor.onSubmit = text => { submitted = text; };
	type("\r");
	assert.equal(submitted, 'Notes on what you wrote:\n\n[1] "Line 0."\nedited\n\ndraft');
});

test("/chat chips follow the active column and bring an offscreen comment back for editing", t => {
	const { screen, chat, popup, sent, tui } = setup(t);
	tui.terminal.rows = 20;
	chat.apply({ type: "message", id: 1, by: "alice", text: Array.from({ length: 50 }, (_, i) => `Line ${i}.`).join("\n") });
	screen.refresh(); screen.render(120);
	for (const thread of [false, true]) {
		if (thread) { screen.handleInput("\x1b[A"); screen.handleInput("\t"); screen.render(160); }
		const render = () => screen.render(thread ? 160 : 120).map(plain);
		for (const key of "ggc") screen.handleInput(key);
		render();
		const column = screen.columns.get(thread ? "thread" : "messages");
		const { col, width } = popup().options;
		assert.equal(width, Math.min(64, column.width - 4));
		assert.equal(col, column.x + 4 - (thread ? 1 : 0), "align with the passage, shifting left for the narrow thread");
		assert.ok(col + width < column.x + column.width);
		popup().setText("question"); popup().handleInput("\r");
		for (const key of "G\x1b") screen.handleInput(key);
		const lines = render(), y = lines.length - 4, x = lines[y].lastIndexOf(" 1 ") + 1;
		assert.ok(x > (thread ? 90 : 24));
		const click = x => screen.handleMouse({ type: "click", x, y, button: "left" });
		click(x - 2);
		assert.equal(popup(), undefined);
		click(x);
		assert.equal(popup()?.getText(), "question");
		assert.ok(render().some(line => line.slice(x - 2).includes("Line 0.")));
		popup().handleInput("\x04");
	}
	assert.deepEqual(sent, []);
});

test("the /chat wheel scrolls rows within a long post instead of picking another message", t => {
	const { screen, chat, tui } = setup(t);
	tui.terminal.rows = 20;
	chat.apply({ type: "message", id: 1, by: "alice", text: Array.from({ length: 50 }, (_, i) => `Line number ${i}.`).join("\n") });
	screen.refresh();
	const first = () => Number(/Line number (\d+)/.exec(plain(screen.render(120).join("")))[1]);
	const end = first();
	screen.handleMouse({ type: "wheel", x: 45, y: 6, wheelDelta: -4 });
	assert.equal(first(), end - 4);
	screen.handleMouse({ type: "wheel", x: 45, y: 6, wheelDelta: 3 });
	assert.equal(first(), end - 1);
});

test("a /chat comment-only draft survives closing but cannot follow you into another project", t => {
	const { screen, chat, open, popup, sent } = setup(t);
	chat.apply({ type: "message", id: 1, by: "alice", text: "Read this." });
	screen.refresh(); screen.render(120);
	screen.handleInput("G"); screen.handleInput("c");
	popup().setText("stay here"); popup().handleInput("\r");
	for (const key of "\x1b\x1b\x1b") screen.handleInput(key);
	open(new Map()).handleInput("\r");
	assert.deepEqual(sent, []);
	open().handleInput("\r");
	assert.deepEqual(sent, [['Notes on what you wrote:\n\n[1] "Read this."\nstay here', undefined, "main"]]);
});

test("a /chat comment cannot follow a draft into a different thread", t => {
	const { screen, chat, popup, sent } = setup(t);
	chat.apply({ type: "message", id: 1, by: "alice", text: "Read this." });
	screen.refresh();
	const type = keys => { for (const key of keys) screen.handleInput(key); };
	screen.render(120);
	type("Gc"); popup().setText("why?"); popup().handleInput("\r");
	screen.handleInput("\x1b[A");
	const picked = plain(screen.render(120).join(""));
	type("\tithread reply\r");
	assert.deepEqual(sent, [["thread reply", 1, undefined]]);
	assert.match(picked, /NORMAL/);
	type("\x08\r");
	assert.deepEqual(sent[1], ['Notes on what you wrote:\n\n[1] "Read this."\nwhy?', undefined, "main"]);
});

test("a digit typed with a pending /chat comment cannot answer a blocked task", t => {
	const { screen, chat, popup, sent } = setup(t);
	chat.apply({ type: "task", id: 1, by: "alice", title: "Choose", text: "Pick one." });
	chat.apply({ type: "settle", task: 1, by: "bob", state: "blocked", text: "Which?", options: ["One", "Two"] });
	screen.refresh();
	screen.handleInput("\x1b[A"); screen.handleInput("\t"); screen.render(120);
	screen.handleInput("G"); screen.handleInput("c");
	popup().setText("why?"); popup().handleInput("\r");
	screen.handleInput("i"); screen.handleInput("1");
	assert.deepEqual(sent, []);
	screen.handleInput("\r");
	assert.match(sent[0][0], /why\?\n\n1$/);
});

test("ranges keep whole paragraph endpoints, highlight just the selected units and relocate every passage", () => {
	const reader = new Reader(), notes = new Notes(reader);
	const rows = [BODY_MARK + "First. Second.", "", BODY_MARK + "Third. Fourth."];
	const rect = { x: 0, y: 0, width: 30, height: 5 };
	reader.move(rows, "gg"); reader.move(rows, "}"); reader.visual(rows); reader.move(rows, "[");
	const painted = reader.paint(rows.map(plain), rows, { rect }, 0, theme, true);
	assert.match(painted[0], /^First\. .*\x1b\[7mSecond\./);
	assert.match(painted[2], /\x1b\[7mThird\..*\x1b\[7mFourth\./);
	const note = notes.open(rows);
	assert.equal(note.quote, "Second. Third. Fourth.");
	reader.visual(rows); reader.move(rows, "}");
	assert.equal(notes.open(rows), note);
	reader.move(rows, "gg"); reader.visual(rows); reader.move(rows, "}");
	const longer = notes.open(rows);
	assert.notEqual(longer, note);
	notes.drop(longer);
	const reflow = [BODY_MARK + "First.", BODY_MARK + "Second.", "", BODY_MARK + "Third.", BODY_MARK + "Fourth."];
	reader.move(rows, "gg"); reader.visual(rows); reader.move(rows, "]");
	assert.equal(reader.text(reflow), "First. Second.");
	const frame = { rows: reflow, rect, top: 0, theme };
	notes.highlight(reflow.map(plain), frame);
	for (const row of [1, 3, 4]) assert.equal(notes.at({ row, col: 0 }), note);
	notes.highlight([], { ...frame, rows: reflow.slice(0, 4) });
	assert.equal(notes.at({ row: 1, col: 0 }), undefined, "never tint a partial quote");
});

test("an ordinary prompt retires the previous sent annotation", t => {
	const { editor, type, popup, paint } = conversation(t, [BODY_MARK + "One.", "", "", ""]);
	editor.onSubmit = () => {};
	const before = paint()[0];
	type("ggc");
	popup().setText("note"); popup().handleInput("\r");
	type("\x1b\r");
	assert.notEqual(paint()[0], before);
	type("inext\r");
	assert.equal(paint()[0], before);
});

test("only the last submission keeps sent comments, and quote limits count code points", () => {
	const reader = new Reader(), notes = new Notes(reader);
	const quote = "a".repeat(598) + "😀😀", rows = [BODY_MARK + quote, "", BODY_MARK + "Two."];
	reader.move(rows, "gg");
	notes.save(notes.open(rows), "one");
	assert.ok(notes.compose("").includes(quote));
	notes.markSent();
	reader.move(rows, "G");
	const second = notes.open(rows);
	notes.save(second, "two");
	notes.markSent();
	assert.deepEqual(notes.list, [second]);
	assert.equal(notes.at({ row: 0, col: 0 }), undefined);
	notes.markSent([]);
	assert.deepEqual(notes.list, []);
});

test("comments align with the passage and previews fit the text up to 64 columns", () => {
	const rows = [BODY_MARK + "      A short passage.", "", "", ""], reader = new Reader(), notes = new Notes(reader);
	reader.move(rows, "gg");
	const note = notes.open(rows);
	const frame = { rows, top: 0, theme, rect: { x: 9, y: 0, width: 120, height: rows.length } };
	const base = rows.map(() => "·".repeat(136));
	const preview = text => {
		notes.save(note, text);
		return notes.decorate(notes.highlight(base, frame), frame, note).map(plain);
	};
	const beside = text => base[0].slice(0, 15) + text + base[0].slice(15 + visibleWidth(text));
	assert.equal(preview("yes")[1], beside("▌ 1 yes "));
	assert.equal(preview("漢字")[1], beside("▌ 1 漢字 "));
	const long = preview("a".repeat(105));
	assert.equal(long[1], beside("▌ 1 " + "a".repeat(59) + " "));
	assert.equal(long[2], beside(("▌   " + "a".repeat(46)).padEnd(64)));
	let box;
	notes.decorate(base, frame, undefined, { note, height: 3, place: p => box = p });
	assert.deepEqual(box, { row: 1, col: 15, width: 64 });
});

test("table comments use each cell's padding without shifting borders; code stays in the margin", () => {
	const reader = new Reader(), notes = new Notes(reader);
	const rows = [BODY_MARK + CODE_MARK + "1\x07    ┆ code ┆   ", BODY_MARK + "   │ a │ b │   "];
	const frame = { rows, rect: { x: 0, y: 0, width: 15, height: 2 }, top: 0, theme };
	for (const key of ["gg", "]", "]"]) {
		reader.move(rows, key);
		notes.open(rows);
	}
	const lines = notes.decorate(notes.highlight(rows.map(plain), frame), frame);
	assert.deepEqual(lines.map(plain), ["    ┆ code ┆ 1 ", "   │ a2│ b3│   "]);
});

test("table markers stay inside wide, narrow and right-aligned cells and never cover text", () => {
	const reader = new Reader(), notes = new Notes(reader);
	const row = "│ 界    │ b  │   c│d│   ";
	const rows = [BODY_MARK + row];
	const frame = { rows, rect: { x: 3, y: 0, width: visibleWidth(row), height: 1 }, top: 0, theme };
	for (const key of ["gg", "]", "]", "]"]) {
		reader.move(rows, key);
		notes.open(rows);
	}
	const draw = () => plain(notes.decorate(notes.highlight(["L  " + row + "  R"], frame), frame)[0]);
	assert.equal(draw(), "L  │ 界 1  │ b2 │  3c│d│ 4   R");
	notes.list[1].n = 10;
	assert.equal(draw(), "L  │ 界 1  │ b10│  3c│d│ 4   R");
});

test("a tight prose row uses the existing space before the next sentence for a single digit", () => {
	const reader = new Reader(), notes = new Notes(reader);
	const rows = ["Intro.", "Implementation. It", "works."].map(line => BODY_MARK + line.padEnd(21));
	const frame = { rows, rect: { x: 0, y: 0, width: 21, height: 3 }, top: 0, theme, scrollbar: true };
	for (const key of ["gg", "]", "]"]) {
		reader.move(rows, key);
		notes.open(rows);
	}
	const lines = notes.decorate(notes.highlight(rows.map(plain), frame), frame);
	assert.equal(plain(lines[1]), "Implementation.2It   ");
	assert.match(lines[1], /\x1b\[7m2\x1b\[27m/);
	assert.equal(plain(lines[2]), "works. 3 ".padEnd(21));
});

test("Vim counts graphemes and only live paste markers as single characters", t => {
	const { editor } = setup(t);
	const edit = (text, keys) => {
		editor.setText("");
		editor.handleInput("i");
		editor.handleInput(`\x1b[200~${text}\x1b[201~`);
		for (const key of "\x1b" + keys) editor.handleInput(key);
		assert.ok(editor.getExpandedText().isWellFormed());
		return editor.getExpandedText();
	};
	assert.equal(edit("abcd😀", "x"), "abcd");
	assert.equal(edit("a👩‍💻éz", "h2X"), "éz");
	assert.equal(edit("a👩‍💻éz", "0l2dl"), "az");
	assert.equal(edit("a👩‍💻éz", "hvhd"), "az");
	assert.equal(edit("é🐱", "0de"), "");
	assert.equal(edit("[paste #1 +21 lines]", "x"), "[paste #1 +21 lines");
	const paste = "payload\n".repeat(20);
	assert.equal(edit(paste, "x"), "");
	editor.handleInput("u");
	assert.equal(editor.getExpandedText(), paste);
	editor.handleInput("v"); editor.handleInput("U");
	assert.equal(editor.getExpandedText(), paste);
});

for (const typed of ["", "urgent"]) test(`a comment is a draft for exit, idle Escape and configured follow-up (${typed || "alone"})`, t => {
	const { editor, popup, tui } = setup(t, true, {}, { isIdle: () => true });
	const view = { scrollTop: 0, viewportHeight: 10, scrollTo() {} };
	tui.getPrimaryScrollView = () => view;
	tui.currentLayout = { root: { scrollView: view, scrollContentLines: [BODY_MARK + "Previous reply."] } };
	editor.handleInput("]"); editor.handleInput("c");
	const note = popup().note;
	popup().setText("Pending comment"); popup().handleInput("\r");
	editor.handleInput("\x1b"); editor.handleInput("i");
	editor.onCtrlD = editor.onEscape = () => assert.fail("not an empty editor");
	editor.handleInput("\x04"); editor.handleInput("\x1b"); editor.handleInput("\x1b");
	if (typed) editor.handleInput("i");
	editor.setText(typed);
	let queued;
	editor.onAction("app.message.followUp", () => { queued = editor.getExpandedText(); editor.setText(""); });
	editor.handleInput("\x14");
	assert.match(queued, /Pending comment/);
	assert.ok(queued.endsWith(typed));
	assert.equal(note.sent, true);
});

test("early Escape restores editable comment chips and the original draft; resend attaches each comment once", async t => {
	const commands = {}, sent = [], branch = [], bus = {};
	const held = () => { let hold = false; bus[CHECK_DRAFTS](() => { hold = true; }); return hold; };
	let undo, busy = false;
	const { tui, ctx, editor, popup, events } = setup(t, true, {
		events: { on: (name, fn) => bus[name] = fn },
		registerCommand: (name, cmd) => commands[name] = cmd,
		sendUserMessage: cmd => { undo = commands[cmd.slice(1)].handler("", ctx); },
	}, {
		mode: "tui", isIdle: () => !busy, hasPendingMessages: () => false,
		sessionManager: { getLeafId: () => branch.at(-1)?.id ?? null, getBranch: () => [...branch] },
		abort: () => { busy = false; }, waitForIdle: async () => {},
		ui: { getEditorText: () => editor.getExpandedText(), setEditorText: text => editor.setText(text) },
		navigateTree: async id => {
			const entry = branch.pop(); assert.equal(id, entry.id);
			events.session_tree(); editor.setText(entry.message.content);
			return { cancelled: false };
		},
	});
	const view = { scrollTop: 0, viewportHeight: 10, scrollTo() {} };
	tui.getPrimaryScrollView = () => view;
	tui.currentLayout = { root: { scrollView: view, scrollContentLines: [BODY_MARK + "The quoted passage."] } };
	editor.onSubmit = text => {
		events.input({ source: "interactive", text }, ctx);
		events.before_agent_start({ messageType: "user", prompt: text }, ctx);
		sent.push(text); branch.push({ type: "message", id: `m${sent.length}`, message: { role: "user", content: text } }); busy = true;
	};
	editor.handleInput("]"); editor.handleInput("c");
	const note = popup().note;
	popup().setText("First paragraph.\n\nSecond paragraph."); popup().handleInput("\r");
	editor.handleInput("\x1b"); editor.handleInput("i");
	const draft = "  keep this\nline break  ";
	editor.setText(draft); editor.handleInput("\r");
	assert.equal(note.sent, true);
	assert.equal(held(), false);
	assert.match(sent[0], /\[1\] "The quoted passage\."\nFirst paragraph\.\nSecond paragraph\./);
	editor.handleInput("\x1b"); await undo;
	assert.equal(editor.getText(), draft);
	assert.equal(note.sent, false);
	assert.equal(note.text, "First paragraph.\n\nSecond paragraph.");
	assert.ok(note.spans.length);
	assert.equal(plain(editor.render(80)[0]).trim(), "1");
	editor.handleInput("\r");
	assert.deepEqual(sent, [sent[0], sent[0]]);
	assert.equal(note.sent, true);

	// A comments-only submission comes back as a chip above an empty prompt.
	editor.handleInput("\x1b"); await undo;
	editor.setText(""); editor.handleInput("\r"); editor.handleInput("\x1b"); await undo;
	assert.equal(editor.getText(), "");
	assert.equal(held(), true, "an unsent comment alone keeps a worker open");
	assert.equal(plain(editor.render(80)[0]).trim(), "1");
});
