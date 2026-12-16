import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { Chat } from "../extensions/lib/chat.ts";
import { unseen } from "../extensions/lib/chat-act.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";

const alice = "alice-with-a-name-longer-than-the-sidebar";
const history = [
	{ type: "message", id: 1, dm: true, by: "you", to: [alice], text: "Question" },
	{ type: "reply", on: 1, by: `${alice}@abcd`, to: ["you"], text: "Answer" },
	{ type: "reply", on: 1, by: `${alice}@abcd`, text: "One more detail" }, // recipients are implicit in a DM
	{ type: "got", by: `${alice}@abcd`, seq: 2 }, // agent delivery isn't the person's read receipt
	{ type: "message", id: 2, dm: true, by: "bob@b", to: ["you"], text: "Hi" },
	{ type: "message", id: 3, dm: true, by: "bob@b", to: [alice], text: "Between agents" },
];

// Opening another screen replays the project's log, including messages received with /chat closed.
function open(events, dmId) {
	const chat = new Chat();
	for (const event of events) chat.apply(event);
	function append(event) { events.push(event); chat.apply(event); }
	const keep = text => text;
	const theme = { fg: (_, text) => text, bg: (_, text) => text, bold: keep, inverse: keep };
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 24 } }, theme,
		{ matches: (key, action) => key === action }, {
			read: () => chat, marks: () => undefined, mark() {},
			seen: seqs => seqs.forEach(seq => append({ type: "got", by: "you", seq })),
		}, "Project", () => {}, {}, undefined, undefined, undefined, dmId);
	const sidebar = (width = 120) => screen.render(width).map(line => stripTerminalSequences(line).split(" │ ")[0].trimEnd());
	return { chat, screen, sidebar, append };
}

test("unopened DMs show per-conversation and total counts, even in a narrow sidebar", () => {
	const { chat, screen, sidebar } = open([...history]);
	assert.deepEqual(unseen(chat, "you"), [2, 3, 5]);
	assert.match(sidebar().join("\n"), /Direct messages +● 3 +\+/);
	for (const width of [80, 120]) {
		const rows = sidebar(width);
		assert.match(rows.find(row => row.startsWith("Direct")), /● 3 +\+/);
		assert.match(rows.find(row => row.includes("alice")), /● 2$/);
		assert.match(rows.find(row => row.includes("bob")), /● 1$/);
	}
	screen.handleInput("tui.select.confirm"); // actively reading #main, not the DM
	screen.refresh();
	assert.deepEqual(unseen(chat, "you"), [2, 3, 5]);
});

test("entering via a DM badge reads that conversation and leaves the next one waiting", () => {
	const log = [...history];
	assert.deepEqual(unseen(open(log, 1).chat, "you"), [5]);
	assert.deepEqual(unseen(open(log, 2).chat, "you"), []);
});

test("only opening a DM reads it; a preview, refresh and outgoing replies do not", () => {
	const log = [...history];
	const { chat, screen, sidebar, append } = open(log);
	screen.handleInput("tui.select.down"); // highlight Alice; remain in the sidebar
	screen.render(120);
	screen.handleMouse({ type: "wheel", x: 42, y: 4, wheelDelta: -1 });
	screen.refresh();
	assert.deepEqual(unseen(chat, "you"), [2, 3, 5]);
	screen.handleInput("tui.select.confirm");
	assert.deepEqual(unseen(chat, "you"), [5]);
	assert.ok(!sidebar().find(row => row.includes("alice")).includes("●"));
	append({ type: "reply", on: 1, by: alice, text: "While open" });
	screen.refresh();
	assert.deepEqual(unseen(chat, "you"), [5]);
	screen.handleInput("tui.select.cancel"); // sidebar still previews Alice
	append({ type: "reply", on: 1, by: alice, to: ["you"], text: "After leaving" });
	const incoming = chat.seq;
	append({ type: "reply", on: 1, by: "you", to: [alice], text: "Outgoing" });
	screen.refresh();
	assert.deepEqual(unseen(chat, "you"), [incoming, 5]);

	const reopened = open(log);
	assert.deepEqual(unseen(reopened.chat, "you"), [incoming, 5]);
	const rows = reopened.sidebar();
	const y = rows.findIndex(row => row.includes("bob"));
	reopened.screen.handleMouse({ type: "click", button: "left", x: 1, y });
	assert.deepEqual(unseen(reopened.chat, "you"), [incoming]);
	assert.match(reopened.sidebar().find(row => row.startsWith("Direct")), /● 1/);
});
