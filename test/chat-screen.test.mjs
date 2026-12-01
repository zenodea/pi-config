import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { Chat } from "../extensions/lib/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";

const plain = { fg: (_color, text) => text, bold: (text) => text };
const KEYS = { "tui.select.up": "\x1b[A", "tui.select.down": "\x1b[B", "tui.select.confirm": "\r", "tui.select.cancel": "\x1b" };
const keys = { matches: (data, id) => KEYS[id] === data };

/** A chat with a task that waits for a decision, a finished task, a message and a direct message. */
function room() {
	const chat = new Chat();
	const events = [
		{ type: "task", by: "main@aaaa", id: 1, title: "pick a library" },
		{ type: "claim", by: "main@aaaa", task: 1, epoch: 1, until: Date.now() + 60_000 },
		{ type: "settle", by: "main@aaaa", task: 1, epoch: 1, state: "blocked", text: "Which one?", options: ["nom", "pest"] },
		{ type: "task", by: "main@aaaa", id: 2, title: "write the parser" },
		{ type: "message", by: "parser@bbbb", id: 3, text: "@main the parser is done", to: ["main"] },
		{ type: "message", by: "main@aaaa", id: 4, text: "keep the old keys", to: ["parser"], dm: true },
	];
	for (const event of events) chat.apply(event);
	return chat;
}

function open(chat = room()) {
	const calls = [];
	let closed = false;
	const act = (name) => (...args) => {
		calls.push([name, ...args]);
		return `${name} done`;
	};
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 12 } }, plain, keys, { read: () => chat, say: act("say"), unblock: act("unblock"), reopen: act("reopen"), cancel: act("cancel") }, "project", () => (closed = true));
	return { screen, calls, type: (text) => [...text].forEach((key) => screen.handleInput(key)), press: (id) => screen.handleInput(KEYS[id]), closed: () => closed };
}

test("chat screen: fills the terminal, opens on what waits for me, and lists tasks before messages", () => {
	const { screen } = open();
	const lines = screen.render(80);
	assert.equal(lines.length, 12);
	for (const line of lines) assert.equal(visibleWidth(line), 80, JSON.stringify(line));
	const left = lines.slice(2, 8).map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").split(" │ ")[0].trimEnd());
	assert.deepEqual(left, [" + new message", "▌⚑ #1 pick a library", " ○ #2 write the parser", " dm main, parser", " #3 parser: @main the parse…", ""]);
	assert.match(lines[2], / │ #1 pick a library\s*$/);
	assert.match(lines.join("\n"), /1 nom {3}2 pest/);
	assert.match(lines[10], /^1-9 decides · ctrl\+x cancels the task/);
});

test("chat screen: a digit decides, enter says what is typed on the open thread or in the room, escape closes", () => {
	const { screen, calls, type, press, closed } = open();
	type("2");
	assert.deepEqual(calls.at(-1), ["unblock", 1, "pest"]);
	assert.match(screen.render(80)[10], /^unblock done/);
	// Down twice: the direct message. What is typed there is a reply on it.
	press("tui.select.down");
	press("tui.select.down");
	type("ok 2 go");
	press("tui.select.confirm");
	assert.deepEqual(calls.at(-1), ["say", "ok 2 go", 4]);
	// The first row is the room.
	for (let i = 0; i < 5; i++) press("tui.select.up");
	type("@everyone stop");
	press("tui.select.confirm");
	assert.deepEqual(calls.at(-1), ["say", "@everyone stop", undefined]);
	assert.equal(closed(), false);
	press("tui.select.cancel");
	assert.equal(closed(), true);
});
