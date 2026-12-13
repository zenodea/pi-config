import assert from "node:assert/strict";
import { test } from "node:test";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { Chat } from "../extensions/lib/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";

test("dragging across a labeled code box in /chat copies the code, not the label", () => {
	initTheme("dark", false);
	const chat = new Chat();
	chat.apply({ type: "message", id: 1, by: "you", text: "```python\nprint(42)\n```" });
	const copied = [];
	const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: s => s, inverse: s => s };
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 20 } }, theme, { matches: () => false },
		{ read: () => chat, marks: () => ({}), mark() {}, seen() {}, copy: text => copied.push(text) }, "Project", () => {}, getMarkdownTheme());
	screen.handleInput("\x0c");
	const rows = screen.render(90).map(stripTerminalSequences);
	const top = rows.findIndex(line => line.includes(" python ┄╮"));
	assert.ok(top >= 0);
	const x = rows[top].indexOf("python");
	for (const [type, col, y] of [["press", x, top], ["drag", x, top + 2], ["release", x, top + 2]]) screen.handleMouse({ type, x: col, y, button: "left" });
	assert.deepEqual(copied, ["print(42)"]);
});

test("/chat dismisses a drag highlight on the next action, not on hover or refresh", () => {
	const chat = new Chat(), copied = [];
	for (let id = 1; id <= 8; id++) chat.apply({ type: "message", id, by: "you", text: `Message ${id}.` });
	const keep = s => s, theme = { fg: (_, s) => s, bg: (_, s) => s, bold: keep, inverse: keep };
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 17 } }, theme, { matches: () => false },
		{ read: () => chat, marks: () => ({}), mark() {}, seen() {}, copy: s => copied.push(s) }, "Project", () => {}, {});
	screen.handleInput("\x0c");
	for (const action of ["wheel", "right press", "key"]) {
		const rows = screen.render(90).map(stripTerminalSequences), y = rows.findIndex(line => line.includes("Message ") && !line.includes("#main")), x = rows[y].indexOf("Message ");
		const mouse = (type, col = x, button = "left") => screen.handleMouse({ type, x: col, y, button, wheelDelta: -1 });
		mouse("press"); mouse("drag", x + 6); mouse("release", x + 6); mouse("move", x + 7, "none"); screen.refresh();
		const highlighted = () => screen.render(90).some(line => line.includes("\x1b[7mMessage\x1b[27m"));
		assert.ok(highlighted());
		if (action === "wheel") mouse("wheel", x, "none"); else if (action === "right press") mouse("press", x, "right"); else screen.handleInput("a");
		assert.equal(highlighted(), false, action);
	}
	assert.deepEqual(copied, ["Message", "Message", "Message"]);
});

test("copy feedback cuts through the top border above the mode without shifting any chat rows", () => {
	const chat = new Chat();
	for (let id = 1; id <= 10; id++) chat.apply({ type: "message", id, by: "you", text: `Line number ${id}.` });
	const copied = [];
	const keep = (s) => s;
	const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: keep, inverse: keep };
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 17 } }, theme, { matches: () => false },
		{ read: () => chat, marks: () => ({}), mark() {}, seen() {}, copy: text => copied.push(text) }, "Project", () => {}, {});
	screen.input.modeLabel = () => " NORMAL ";
	screen.handleInput("\x0c"); // Ctrl+L: enter the channel
	const draw = () => screen.render(90).map(stripTerminalSequences);
	const before = draw();
	const y = before.findIndex(line => line.includes("Line number 10."));
	assert.ok(y >= 0);
	const x = before[y].indexOf("Line number 10.");
	for (const [type, col] of [["press", x], ["drag", x + 3], ["release", x + 3]]) screen.handleMouse({ type, x: col, y, button: "left" });
	assert.deepEqual(copied, ["Line"]);
	const after = draw();
	assert.match(after.at(-3), /╭─ Message #main ─+ Copied ╮$/);
	assert.equal(after.at(-3).indexOf("Copied"), after.at(-1).indexOf("NORMAL"));
	assert.deepEqual(after.slice(0, -3), before.slice(0, -3));
	assert.deepEqual(after.slice(-2), before.slice(-2));
	assert.equal(after.at(-3).length, before.at(-3).length);
	screen.handleInput("a");
	const cleared = draw();
	assert.equal(cleared.at(-1), before.at(-1));
	assert.deepEqual(cleared.slice(0, -2), before.slice(0, -2));
});
