import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, describe, draw, folds, groupItems, scan, thoughtRows, withoutThoughts } from "../extensions/lib/grouped.ts";

const plain = { fg: (_color, text) => text, bold: (text) => text };
const marked = { fg: (color, text) => `<${color}>${text}</>`, bold: (text) => `*${text}*` };

let ids = 0;
const call = (name, args, extra = {}) => {
	const tool = { name, args, done: true, isError: false, output: "", ...extra };
	return { id: `c${++ids}`, elapsedMs: 0, open: false, body: [], done: tool.done, ...describe(tool, extra.fallback) };
};
const edit = (path, plus, minus) => call("edit", { path }, { details: { diff: [...Array(plus).fill("+1 a"), ...Array(minus).fill("-1 b")].join("\n") } });
const text = (calls, width = 75, paint = plain) => draw(paint, calls, width, "⠋").map((row) => row.text).join("\n");

test("grouped: neighbouring runs merge, edits stay apart, a failure is counted", () => {
	const long = "also searched for an identifier whose name is too long";
	const calls = [
		call("grep", { pattern: "cache_warm" }),
		...["src/interactive-mode.js", "ui/fork_picker.zig", "src/sessions.zig", "src/session.zig"].map((path) => call("read", { path })),
		call("find", { pattern: "thinking" }),
		call("grep", { pattern: "normalizeName(" }),
		call("grep", { pattern: "seedBranchCopy" }),
		...Array.from({ length: 5 }, () => call("grep", { pattern: long })),
		edit("src/session.zig", 58, 18),
		edit("src/sessions.zig", 3, 1),
		call("bash", { command: "git add src; git commit -m 'a; b'; lodestar inbox; long_command_name_one_that_would_not_fit; long_command_name_two_that_would_not_fit" }),
		call("bash", { command: "zig fmt && zig build test" }, { isError: true, output: "\n  +- compile exe\n\nCommand exited with code 1" }),
	];
	assert.equal(
		text(calls),
		[
			"● Searched, read files, edited files, and more · 1 failed",
			"├ Searched cache_warm",
			"├ Read interactive-mode.js, fork_picker.zig, sessions.zig, session.zig",
			"├ Searched thinking, normalizeName(, seedBranchCopy +5 more",
			"├ Edited src/session.zig +58 / -18",
			"├ Edited src/sessions.zig +3 / -1",
			"├ Ran git add, git commit, lodestar inbox +2 more",
			"└ Exited 1 zig fmt, zig build test",
		].join("\n"),
	);
	assert.equal(text([edit("src/session_report.zig", 1, 0)]), "● Edited src/session_report.zig +1 ✓");
});

test("grouped: a running call spins, says how long, and has no success mark", () => {
	const running = { ...call("bash", { command: "npm test" }, { done: false }), elapsedMs: 65_000 };
	assert.equal(text([running]), "● ⠋ Running npm test (1m5s)");
	assert.equal(text([call("read", { path: "a.ts" }), running]), "● Read a file, ran a command\n├ Read a.ts\n└ ⠋ Running npm test (1m5s)");
	assert.equal(text([running], 75, marked), "<accent>● </><accent>⠋</> <text>Running </><text>*npm*</><dim> test</><dim> (1m5s)</>");
});

test("grouped: an open entry shows its body, stops merging, and its rows name what a click toggles", () => {
	const first = call("read", { path: "a.ts" });
	const second = { ...call("read", { path: "b.ts" }), open: true, body: ["line one", "line two"] };
	const third = call("read", { path: "c.ts" });
	const rows = draw(plain, [first, second, third], 60, "⠋");
	assert.deepEqual(
		rows.map((row) => row.text),
		["● Read files ✓", "├ Read a.ts", "├ Read b.ts", "│ line one", "│ line two", "└ Read c.ts"],
	);
	assert.deepEqual(rows.map((row) => row.ids), [[], [first.id], [second.id], [second.id], [second.id], [third.id]]);
	// Closed, the three share a line, and a click on it opens all three.
	assert.deepEqual(draw(plain, [first, { ...second, open: false }, third], 60, "⠋")[0], { text: "● Read a.ts, b.ts, c.ts ✓", ids: [first.id, second.id, third.id] });
});

test("grouped: what each kind of call is called", () => {
	assert.equal(text([call("read", { path: "/x/skills/rex/SKILL.md" })]), "● Read skill rex ✓");
	assert.equal(text([call("read", { path: "a.ts", offset: 10, limit: 5 })]), "● Read a.ts L10-14 ✓");
	assert.equal(text([call("write", { path: "a.ts", content: "one\ntwo\n" })]), "● Wrote a.ts +2 ✓");
	assert.equal(text([call("write", { path: "a.ts", content: "x" }, { isError: true })]), "● Failed a.ts · 1 failed");
	assert.equal(text([call("web_fetch", { url: "https://pi.dev/docs/x" })]), "● Fetched pi.dev ✓");
	assert.equal(text([call("mcp__linear__list_issues", {})]), "● Called linear/list_issues ✓");
	assert.equal(text([call("board", { action: "claim" }, { fallback: "Claimed the next task" })]), "● Claimed the next task ✓");
	assert.equal(text([{ ...call("read", {}), kind: "thinking", values: [], elapsedMs: -1 }, { ...call("read", {}), kind: "thinking", values: [], elapsedMs: 65_000 }, call("ls", {})]), "● Listed a folder ✓\n├ Thought\n├ Thought (1m05s)\n└ Listed .");
	const published = { ...call("artifact", { action: "publish" }, { fallback: "Published Plan · v2" }), unmarked: true, address: "http://127.0.0.1:4100/a/x" };
	assert.equal(text([published]), "● Published Plan · v2 · \x1b]8;;http://127.0.0.1:4100/a/x\x1b\\http://127.0.0.1:4100/a/x\x1b]8;;\x1b\\");
	assert.equal(text([published], 40), "● Published Plan · v2");
	assert.equal(text([call("artifact", { action: "list" }, { fallback: "Listed artifacts" }), call("subagent", {}, { fallback: "Messaged parser  fix it" })]), "● Used an artifact, used a subagent ✓\n├ Listed artifacts\n└ Messaged parser  fix it");
	// Control sequences in an argument never reach the terminal.
	assert.equal(text([call("grep", { pattern: "a\x1b[31mb\nc" })]), "● Searched ab c ✓");
});

test("grouped: commands names the programs, not their arguments or quoted separators", () => {
	assert.deepEqual(commands("FOO=1 env git -C x status | head -3 && echo 'a; b' 2>&1"), ["git", "head", "echo"]);
	assert.deepEqual(commands("cd /tmp; npm run check"), ["cd", "npm run"]);
	assert.deepEqual(commands(""), ["…"]);
});

// A turn as pi stores it: replies in order, my message between turns.
const think = (thinking) => ({ type: "thinking", thinking });
const say = (text) => ({ type: "text", text });
const tool = (id, name = "read", args = {}) => ({ type: "toolCall", id, name, arguments: args });
const reply = (timestamp, ...content) => ({ timestamp, content });
const itemsOf = (...replies) => replies.flatMap((one) => (one === "me" ? ["break"] : scan(one)));
const kinds = (group) => group.map((item) => (item.tool ? `tool ${item.id}` : item.thought !== undefined ? `thought ${item.thought}` : `said ${item.said}`));

test("grouped: a turn is one group, with its thoughts and remarks in order", () => {
	const turn = [
		reply(1, tool("a")),
		reply(2, think("which file"), say("I will check the installer first."), tool("b", "bash")),
		reply(3, think("so that is why"), say("The installers fight over the links.")),
	];
	const groups = groupItems(itemsOf("me", ...turn, "me", reply(4, tool("c"))), true);
	assert.deepEqual(kinds(groups.byTool.get("a")), ["tool a", "thought which file", "said I will check the installer first.", "tool b", "thought so that is why"]);
	assert.equal(groups.byTool.get("b"), groups.byTool.get("a"));
	// My message ends the group: the next turn has its own.
	assert.deepEqual(kinds(groups.byTool.get("c")), ["tool c"]);
	// The remark's reply draws nothing; the answer keeps its words and loses its thought row.
	assert.deepEqual(turn.map(folds), [true, true, false]);
	assert.deepEqual(thoughtRows(turn[2]).map((ids) => ids.every((id) => groups.inTree.has(id))), [true]);
});

test("grouped: what stays out of the tree", () => {
	// A thought with no tool call around it has no tree to join: pi draws it.
	const alone = reply(1, think("easy"), say("Four."));
	assert.equal(groupItems(itemsOf("me", alone), true).inTree.size, 0);
	// Words before a figure are part of the answer; the thought before them joins the tree above.
	const shown = reply(2, think("a picture helps"), say("Here is the idea."), tool("f", "figure"));
	const withFigure = groupItems(itemsOf("me", reply(1, tool("a")), shown), true);
	assert.equal(folds(shown), false);
	assert.deepEqual(kinds(withFigure.byTool.get("a")), ["tool a", "thought a picture helps"]);
	assert.equal(withFigure.byTool.has("f"), false);
	// A failed reply is drawn as pi draws it, and with thinking shown in full a remark ends the group.
	assert.equal(folds({ ...reply(3, say("x"), tool("b")), stopReason: "error" }), false);
	const open = groupItems(itemsOf("me", reply(1, tool("a")), reply(2, think("t"), say("next"), tool("b"))), false);
	assert.notEqual(open.byTool.get("a"), open.byTool.get("b"));
	assert.equal(open.inTree.size, 0);
	// A thought still being written marks its group as live, so the tree keeps drawing.
	const live = groupItems([...itemsOf("me", reply(1, tool("a"))), ...scan(reply(2, think("hm")), true)], true);
	assert.equal(live.liveHead, "a");
});

test("grouped: a reply's rows without the thought rows the tree shows", () => {
	const strip = (rows, hide) => withoutThoughts(rows, (row) => row.startsWith("T"), (row) => row === "", hide)?.map((index) => rows[index]);
	assert.deepEqual(strip(["", "T1", "", "answer"], [true]), ["", "answer"]);
	assert.deepEqual(strip(["", "T1"], [true]), []);
	assert.deepEqual(strip(["", "answer", "", "T1"], [true]), ["", "answer"]);
	assert.deepEqual(strip(["", "T1", "", "answer", "", "T2"], [false, true]), ["", "T1", "", "answer"]);
	// Rows that do not match the reply are left alone.
	assert.equal(strip(["", "answer"], [true]), undefined);
});

test("grouped: a remark and a thought being written are lines of the tree", () => {
	const remark = { id: "s", kind: "said", values: ["I will check the installer first."], done: true, failed: false, elapsedMs: 0, open: false, body: [] };
	const thinking = { id: "t", kind: "thinking", values: [], done: false, failed: false, elapsedMs: 2000, open: false, body: [] };
	assert.equal(text([call("read", { path: "a.ts" }), remark, call("bash", { command: "ls" }), thinking]), "● Read a file, ran a command\n├ Read a.ts\n├ I will check the installer first.\n├ Ran ls\n└ ⠋ Thinking (2s)");
	assert.equal(text([call("read", { path: "a.ts" }), { ...remark, open: true, body: ["I will check", "the installer first."] }]), "● Read a file ✓\n├ Read a.ts\n└ I will check the installer first.\n  I will check\n  the installer first.");
});
