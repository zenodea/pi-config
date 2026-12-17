import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences as plain, visibleWidth } from "@earendil-works/pi-tui";
import { Chat } from "../extensions/lib/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";

function project(events, marks) {
	const chat = new Chat(), sent = [];
	for (const event of events) chat.apply(event);
	const theme = { fg: (_, s) => s, bg: (_, s) => s, bold: s => s, inverse: s => s };
	return function open(width = 120) {
		const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 32 } }, theme,
			{ matches: (data, action) => data === action }, {
				read: () => chat, marks: () => marks && { ...marks }, mark: next => { marks = { ...next }; },
				say: (...args) => sent.push(args),
			}, "Project", () => {}, {});
		const rows = () => screen.render(width).map(plain);
		const sidebar = () => rows().map(row => row.split(" │ ")[0].trimEnd()).join("\n");
		const click = (label, x = 2) => {
			const y = rows().findIndex(row => (x < 16 ? row.split(" │ ")[0] : row).includes(label));
			assert.notEqual(y, -1, label);
			screen.handleMouse({ type: "click", button: "left", x, y });
		};
		const append = event => { chat.apply(event); screen.refresh(); };
		const key = action => screen.handleInput(`tui.select.${action}`);
		return { screen, rows, sidebar, click, append, key, sent };
	};
}

test("the sidebar lists channels, not tasks, and replies between agents do not count as unread", () => {
	const open = project([
		{ type: "message", id: 1, by: "you", text: "Is it ready?" },
		{ type: "reply", on: 1, by: "bob", text: "Nearly" },
		{ type: "task", id: 2, by: "alice", title: "Build it" },
		{ type: "reply", on: 2, by: "bob", text: "Started" },
		{ type: "reply", on: 2, by: "alice", text: "Good" },
		{ type: "settle", task: 2, by: "bob", state: "completed", text: "Built" },
	]);
	const { screen, sidebar, rows, key, click, append } = open();
	assert.doesNotMatch(sidebar(), /Build it/);
	assert.match(sidebar(), /# main +● 3/, "the task, its result, and the answer to me");
	screen.handleMouse({ type: "wheel", x: 40, y: 5, wheelDelta: -1 });
	screen.refresh();
	assert.match(sidebar(), /# main +● 3/, "a preview reads nothing");
	key("confirm");
	assert.match(rows().join("\n"), /Build it/);
	assert.match(sidebar(), /# main +● 1/);
	append({ type: "reply", on: 2, by: "bob", text: "One more thing" });
	assert.match(open().sidebar(), /# main +● 1/, "kept when /chat is opened again");
	click("Is it ready?", 40);
	key("confirm");
	assert.match(rows().join("\n"), /Nearly/);
	assert.doesNotMatch(sidebar(), /●/);
	append({ type: "message", id: 3, by: "alice", text: "While in a thread" });
	assert.match(sidebar(), /# main +● 1/);
});
