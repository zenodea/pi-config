import assert from "node:assert/strict";
import { test } from "node:test";
import { CURSOR_MARKER, stripTerminalSequences as plain } from "@earendil-works/pi-tui";
import modal from "../extensions/modal-editor.ts";
import { Chat } from "../extensions/lib/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";
import { NOTE_BOX, Notes } from "../extensions/lib/notes.ts";
import { Reader } from "../extensions/lib/reader.ts";

const identity = s => s;
const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: identity, inverse: identity };
const paste = s => `\x1b[200~${s}\x1b[201~`;
const keys = { matches: (data, id) => ({ "tui.select.cancel": "\x1b", "app.interrupt": "\x1b", "tui.select.confirm": "\r", "tui.select.down": "\x1b[B" })[id] === data };

function setup(t, vim = true) {
	let popup;
	const tui = { terminal: { rows: 60, write() {} }, requestRender() {}, setShowHardwareCursor() {}, showOverlay(editor) { popup = editor; editor.focused = true; return { hide() { popup = undefined; } }; } };
	const events = {};
	modal({ on: (name, fn) => events[name] = fn, registerCommand() {} });
	const themeKey = Symbol.for("@earendil-works/pi-coding-agent:theme");
	globalThis[themeKey] = theme;
	events.session_start({}, { ui: { setEditorComponent: factory => factory(tui, { borderColor: identity }, keys) } });
	t.after(() => { events.session_shutdown({ reason: "quit" }); delete globalThis[themeKey]; });
	const chat = new Chat(), drafts = new Map(), sent = [];
	const screen = new ChatScreen(tui, theme, keys, { read: () => chat, marks: () => ({}), mark() {}, say: (...args) => sent.push(args) }, "Project", () => {}, {}, undefined, drafts,
		vim ? globalThis[Symbol.for("dotfiles.pi.vim-box")](tui) : undefined);
	screen.focused = true;
	screen.handleInput("\x0c"); // Ctrl+L: enter #main.
	return { screen, drafts, sent, popup: () => popup };
}

// At 80 columns the sidebar and divider take 19, leaving 61 for the input frame.
function chatBody(screen) {
	const rows = screen.render(80).map(row => row.slice(row.indexOf(" │ ") + 3));
	const top = rows.findIndex(row => row.includes("╭─ Message"));
	assert.ok(top >= 0);
	return rows.slice(top + 1, -1);
}

test("chat and comment share five wrapped rows, cursor scrolling and visual selection, without truncating the saved passage note", t => {
	const { screen, popup } = setup(t);
	const notes = new Notes(new Reader());
	const spans = [{ row: 2, start: 0, end: 6 }], note = notes.open("Chosen", spans);
	globalThis[NOTE_BOX].open(notes, note);
	const editor = popup();
	const compare = () => {
		const actual = chatBody(screen), expected = editor.render(61).slice(1, -1);
		assert.deepEqual(actual, expected);
		assert.ok(actual.length <= 5);
		assert.equal(actual.filter(row => row.includes(CURSOR_MARKER)).length, 1);
		return actual;
	};
	assert.equal(compare().length, 1);
	const both = key => { screen.handleInput(key); editor.handleInput(key); };
	screen.handleInput("i"); // Comments start in insert mode.
	const text = ["start " + "界🌲 word ".repeat(18), ...Array.from({ length: 9 }, (_, i) => `line ${i + 2}`)].join("\n");
	both(paste(text.replaceAll("\n", "\r\n")));
	const last = compare();
	assert.doesNotThrow(() => screen.render(24), "narrow columns still fit a wide glyph");
	assert.equal(last.length, 5);
	assert.match(plain(last[0]), /line 6/);
	assert.match(last[4], /line 10/);
	for (const key of ["\x1b", "g", "g", "v", "l"]) both(key);
	const first = compare();
	assert.match(plain(first[0]), /start/);
	assert.ok(first[0].includes("\x1b[7m"));
	assert.ok(first[0].includes(CURSOR_MARKER + "\x1b_pi:fc\x07"), "painting keeps Pi's cursor markers paired");
	assert.ok(first.slice(1).every(row => !row.includes("\x1b[7m")), "selection stops on its wrapped row");
	both("G");
	assert.ok(compare().every(row => row.includes("\x1b[7m")));
	editor.handleInput("\x1b");
	editor.handleInput("\r");
	assert.equal(popup(), undefined);
	assert.deepEqual(notes.ready.map(({ quote, spans, text }) => ({ quote, spans, text })), [{ quote: "Chosen", spans, text }]);
});

test("clicking a scrolled comment edits the visible row; Escape saves and Ctrl+D discards", t => {
	const { popup } = setup(t), owner = new Notes(new Reader());
	const note = owner.open("Quoted passage", []);
	globalThis[NOTE_BOX].open(owner, note);
	const editor = popup(), lines = Array.from({ length: 25 }, (_, i) => `row ${i + 1}`);
	editor.handleInput(paste(lines.join("\n")));
	const shown = editor.render(40);
	assert.equal(shown.length, 7);
	assert.ok(plain(shown[1]).includes("row 21"));
	editor.handleMouse({ type: "click", button: "left", x: 2, y: 1, width: 40, height: 7 });
	editor.handleInput("*");
	editor.handleInput("\x1b"); // normal mode, then save and close
	editor.handleInput("\x1b");
	lines[20] = "*row 21";
	assert.equal(note.text, lines.join("\n"));
	globalThis[NOTE_BOX].open(owner, note);
	popup().handleInput("\x04");
	assert.equal(popup(), undefined);
	assert.deepEqual(owner.list, []);
});

for (const vim of [true, false]) test(`multiline drafts and accepting a mention do not send (${vim ? "Vim" : "plain"} editor)`, t => {
	const { screen, drafts, sent } = setup(t, vim);
	if (vim) screen.handleInput("i");
	const lines = Array.from({ length: 12 }, (_, i) => `draft ${i}`).join("\n");
	screen.handleInput(paste(lines.replaceAll("\n", "\x1b[106;5u"))); // terminal-encoded Ctrl+J inside a paste
	screen.handleInput("\x1b[13;2u"); // Shift+Enter.
	screen.handleInput(paste("@every"));
	screen.handleInput("\r"); // Accept @everyone; don't submit.
	assert.deepEqual(sent, []);
	const expected = `${lines}\n@everyone `;
	screen.handleInput("\x08"); // Ctrl+H leaves the channel.
	assert.equal(drafts.get("#main"), expected);
	screen.handleInput("\x0c");
	assert.ok(chatBody(screen).some(row => plain(row).includes("@everyone")));
	screen.handleInput("\r");
	assert.deepEqual(sent, [[expected.trim(), undefined, "main"]]);
});
