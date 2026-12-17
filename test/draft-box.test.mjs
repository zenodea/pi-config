import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences as plain } from "@earendil-works/pi-tui";
import modal from "../extensions/modal-editor.ts";
import { Chat } from "../extensions/lib/chat.ts";
import { CHECK_DRAFTS } from "../extensions/lib/draft-box.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";
import { BODY_MARK } from "../extensions/lib/reader.ts";

const identity = s => s;
const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: identity, inverse: identity };
const keys = { matches: (data, id) => ({ "tui.select.cancel": "\x1b", "app.interrupt": "\x1b", "tui.select.confirm": "\r", "tui.select.down": "\x1b[B" })[id] === data };

function setup(t, vim = true, api = {}, context = {}) {
	let popup, editor;
	const tui = { terminal: { rows: 60, write() {} }, requestRender() {}, setShowHardwareCursor() {}, showOverlay(editor) { popup = editor; editor.focused = true; return { hide() { popup = undefined; } }; } };
	const events = {};
	modal({ on: (name, fn) => events[name] = fn, registerCommand() {}, ...api });
	const themeKey = Symbol.for("@earendil-works/pi-coding-agent:theme");
	globalThis[themeKey] = theme;
	const ctx = { ...context, ui: { ...context.ui, setEditorComponent: factory => editor = factory(tui, { borderColor: identity }, keys) } };
	events.session_start({}, ctx);
	t.after(() => { events.session_shutdown({ reason: "quit" }); delete globalThis[themeKey]; });
	const chat = new Chat(), drafts = new Map(), sent = [];
	const screen = new ChatScreen(tui, theme, keys, { read: () => chat, marks: () => ({}), mark() {}, say: (...args) => sent.push(args) }, "Project", () => {}, {}, undefined, drafts,
		vim ? globalThis[Symbol.for("dotfiles.pi.vim-box")](tui) : undefined);
	screen.focused = true;
	screen.handleInput("\x0c"); // Ctrl+L: enter #main.
	return { screen, drafts, sent, popup: () => popup, editor, events, tui, ctx };
}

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
