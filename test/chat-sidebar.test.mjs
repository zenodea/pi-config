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

test("long channels paint a window, keep absolute click targets, and expand for the reader", () => {
	const posts = Array.from({ length: 425 }, (_, i) => ({ type: "message", id: i + 1, by: "alice", text: `Post ${i + 1} here` }));
	const { screen, rows, click } = project(posts)();
	screen.handleInput("\x0c"); // enter #main
	assert.match(rows().join("\n"), /Post 425 here/);
	assert.ok(screen.bodies.size < 32);
	click("Post 424 here", 40);
	assert.equal(screen.message, 423);
	rows();
	assert.ok(screen.readKey("gg", 1));
	assert.match(rows().join("\n"), /Post 1 here/);
	const first = screen.bodies.get(posts[0].text);
	assert.ok(first);
	assert.ok(screen.readKey("G", 1));
	assert.match(rows().join("\n"), /Post 425 here/);
	assert.strictEqual(screen.bodies.get(posts[0].text), first, "more than 400 layouts do not cause a full reset");
});

test("workers move to Finished immediately and rejoin active agents for a follow-up", () => {
	const { sidebar, append } = project([
		{ type: "agent", name: "review" }, { type: "agent", name: "build" },
		{ type: "pin", name: "review", keepOpen: true },
	])();
	assert.doesNotMatch(sidebar(), /Finished/);
	append({ type: "message", id: 1, by: "review@aaaa", report: true, text: "Done" });
	assert.match(sidebar(), /Agents\n +● π build\nFinished \(1\)\n +✓ π review/);
	append({ type: "reply", by: "you", on: 1, to: ["review"], text: "Details?" });
	assert.doesNotMatch(sidebar(), /Finished/);
	append({ type: "run", name: "review" });
	append({ type: "reply", by: "review@aaaa", on: 1, text: "All good" });
	append({ type: "idle", name: "review" });
	assert.match(sidebar(), /Finished \(1\)\n +✓ π review/);
	append({ type: "gone", name: "review", automatic: true });
	assert.doesNotMatch(sidebar(), /Finished/);
	assert.match(sidebar(), /# main +● 2/);
});

test("a task shortcut opens only its own thread and stays on it as the sidebar changes", () => {
	const open = project([
		{ type: "channel", name: "release" },
		{ type: "message", id: 1, channel: "release", by: "alice", text: "Channel post" },
		{ type: "task", id: 2, channel: "release", by: "you", title: "Ship" },
		{ type: "claim", task: 2, by: "alice", until: Date.now() + 60_000 },
		{ type: "reply", on: 2, by: "alice", text: "Deploying" },
		{ type: "task", id: 3, channel: "release", by: "you", title: "Docs" },
		{ type: "reply", on: 3, by: "bob", text: "Writing" },
	]);
	const { sidebar, rows, key, click, screen, append, sent } = open();
	assert.match(sidebar(), /# release +● 3\n +├─ ▶ Ship +● 1\n +└─ ○ Docs +● 1/);
	key("down"); key("down"); // preview release, then Ship
	screen.refresh();
	assert.match(sidebar(), /Ship +● 1/);
	click("Ship");
	assert.match(rows()[0], /# release.*Thread/);
	assert.match(rows().join("\n"), /Deploying/);
	screen.handleMouse({ type: "wheel", x: 40, y: 4, wheelDelta: -1 }); // channel beside the thread
	assert.match(sidebar(), /# release +● 2/);
	assert.doesNotMatch(sidebar(), /Ship +●/);
	append({ type: "task", id: 4, by: "you", title: "Earlier channel" });
	append({ type: "reply", on: 2, by: "alice", text: "Just arrived" });
	append({ type: "settle", task: 2, by: "alice", state: "completed", text: "Deployed" });
	assert.doesNotMatch(sidebar(), /Ship/);
	assert.match(rows().join("\n"), /Just arrived/);
	screen.handleInput("y"); key("confirm");
	assert.deepEqual(sent, [["y", 2, undefined]]);
	key("cancel");
	assert.match(sidebar(), /# release +● 2/);
	assert.match(open().sidebar(), /# release +● 2/);
});

test("finished tasks stay for unread replies and results, disappear on open, and return for late replies", () => {
	const open = project([
		{ type: "task", id: 1, by: "you", title: "Build a very long title 界" },
		{ type: "reply", on: 1, by: "alice", text: "Built" },
		{ type: "settle", task: 1, by: "alice", state: "completed" },
		{ type: "task", id: 2, by: "you", title: "Tests" },
		{ type: "settle", task: 2, by: "bob", state: "completed", text: "Passed" },
		{ type: "task", id: 3, by: "you", title: "Silent" },
		{ type: "settle", task: 3, by: "bob", state: "completed" },
	]);
	const { sidebar, rows, key, append, click } = open(80);
	assert.ok(rows().every(row => visibleWidth(row) <= 80));
	assert.match(sidebar(), /✓ B.*… +● 1/);
	assert.doesNotMatch(sidebar(), /Silent/);
	key("down"); key("confirm");
	assert.match(rows()[0], /Thread/);
	assert.match(rows().join("\n"), /Built/);
	assert.doesNotMatch(sidebar(), /✓ B/);
	click("# main");
	assert.match(sidebar(), /✓ Tests +● 1/);
	click("Tests");
	assert.doesNotMatch(sidebar(), /Tests/);
	append({ type: "reply", on: 1, by: "you", text: "Thanks" });
	assert.doesNotMatch(sidebar(), /✓ B/);
	append({ type: "reply", on: 1, by: "alice", text: "Follow-up" });
	assert.match(open().sidebar(), /└─ ✓ Build.*● 1/);
});

test("channel and thread badges survive previews, refresh and reopening /chat independently", () => {
	const open = project([
		{ type: "message", id: 1, by: "alice", text: "Before upgrade" },
		{ type: "reply", on: 1, by: "bob", text: "Old reply" },
		{ type: "reply", on: 1, by: "bob", text: "New reply" },
		{ type: "message", id: 2, by: "alice", text: "Second post" },
		{ type: "reply", on: 2, by: "bob", text: "Second reply" },
	], { "#main": 2 });
	const first = open();
	first.screen.refresh();
	assert.match(first.sidebar(), /# main +● 3/);
	first.screen.handleMouse({ type: "wheel", x: 40, y: 5, wheelDelta: -1 });
	assert.match(first.sidebar(), /# main +● 3/);
	first.key("confirm");
	assert.match(first.sidebar(), /# main +● 2/);
	const { sidebar, rows, click, key, append } = open();
	assert.match(sidebar(), /# main +● 2/);
	assert.equal(rows().filter(row => row.includes("● 1 new")).length, 2);
	click("Second post", 40);
	assert.match(sidebar(), /# main +● 2/);
	key("confirm");
	assert.match(rows().join("\n"), /Second reply/);
	assert.match(sidebar(), /# main +● 1/);
	append({ type: "message", id: 3, by: "alice", text: "While in a thread" });
	assert.match(sidebar(), /# main +● 2/);
	assert.match(open().sidebar(), /# main +● 2/);
});
