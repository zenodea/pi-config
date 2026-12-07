import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { Chat } from "../extensions/lib/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";

test("copy feedback uses the Message box border without shifting any chat rows", () => {
	const chat = new Chat();
	for (let id = 1; id <= 10; id++) chat.apply({ type: "message", id, by: "you", text: `Line number ${id}.` });
	const copied = [];
	const keep = (s) => s;
	const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: keep, inverse: keep };
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 17 } }, theme, { matches: () => false },
		{ read: () => chat, marks: () => ({}), mark() {}, seen() {}, copy: text => copied.push(text) }, "Project", () => {}, {});
	screen.handleInput("\x0c"); // Ctrl+L: enter the channel
	const draw = () => screen.render(90).map(stripTerminalSequences);
	const before = draw();
	const y = before.findIndex(line => line.includes("Line number 10."));
	assert.ok(y >= 0);
	const x = before[y].indexOf("Line number 10.");
	for (const [type, col] of [["press", x], ["drag", x + 3], ["release", x + 3]]) screen.handleMouse({ type, x: col, y, button: "left" });
	assert.deepEqual(copied, ["Line"]);
	const after = draw();
	assert.match(after.at(-1), /╰─ Copied /);
	assert.equal(after.at(-1).indexOf("Copied"), after.at(-3).indexOf("Message"));
	assert.deepEqual(after.slice(0, -1), before.slice(0, -1));
	assert.equal(after.at(-1).length, before.at(-1).length);
	screen.handleInput("a");
	const cleared = draw();
	assert.equal(cleared.at(-1), before.at(-1));
	assert.deepEqual(cleared.slice(0, -2), before.slice(0, -2));
});
