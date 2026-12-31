import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AssistantMessageComponent, CompactionSummaryMessageComponent, CustomMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";
import chat from "../extensions/chat.ts";
import todo from "../extensions/todo.ts";
import background from "../extensions/background-compaction.ts";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, draw } from "../extensions/lib/grouped.ts";
import { liveTheme } from "../extensions/lib/live.ts";
import { OPEN_ARTIFACT } from "../extensions/lib/status-line.ts";
import { SKIP_MARK } from "../extensions/lib/reader.ts";
import { CHAT_VISIBLE } from "../extensions/lib/status-line.ts";

const plain = { fg: (_color, text) => text, bold: (text) => text };

let ids = 0;
const call = (name, args, extra = {}) => {
	const tool = { name, args, done: true, isError: false, output: "", ...extra };
	return { id: `c${++ids}`, elapsedMs: 0, open: false, body: [], done: tool.done, ...describe(tool, extra.fallback) };
};
const edit = (path, plus, minus) => call("edit", { path }, { details: { diff: [...Array(plus).fill("+1 a"), ...Array(minus).fill("-1 b")].join("\n") } });
const text = (calls, width = 75, paint = plain) => draw(paint, calls, width, { branches: new Set(["root"]) }).map((row) => row.text).join("\n");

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
			" ●  17 tool calls · 1 failed",
			" ├─ Searched cache_warm",
			" ├─ Read interactive-mode.js, fork_picker.zig, sessions.zig, session.zig",
			" ├─ Searched thinking, normalizeName(, seedBranchCopy +5 more",
			" ├─ Edited src/session.zig +58 / -18",
			" ├─ Edited src/sessions.zig +3 / -1",
			" ├─ Ran git add, git commit, lodestar inbox +2 more",
			" └─ Exited 1 zig fmt, zig build test",
		].join("\n"),
	);
	assert.equal(text([edit("src/session_report.zig", 1, 0)]), " ●  1 tool call\n └─ Edited src/session_report.zig +1");
});
const tool = (id, name = "read", args = {}) => ({ type: "toolCall", id, name, arguments: args });

async function tree(t, content) {
	const dir = mkdtempSync(join(tmpdir(), "pi-grouped-"));
	const env = process.env;
	process.env = { ...env, PI_CODING_AGENT_DIR: dir };
	t.after(() => {
		process.env = env;
		rmSync(dir, { recursive: true, force: true });
	});
	const { default: grouped } = await import("../extensions/grouped.ts");
	let resolve, toggle;
	const handlers = {}, events = new EventEmitter();
	grouped({ events, on: (name, fn) => { handlers[name] = fn; }, registerToolRenderer: fn => { resolve = fn; }, registerCommand(_name, command) { toggle = command.handler; } });
	t.after(handlers.session_shutdown);
	const replay = (...messages) => ({ sessionManager: { getBranch: () => messages.map(message => ({ type: "message", message })) } });
	handlers.session_start({}, replay({ role: "assistant", content }, ...content.map(c => ({ role: "toolResult", toolCallId: c.id }))));
	return { resolve, handlers, events, toggle, replay };
}

test("native thoughts keep their position and grouping ownership across Ctrl+T, Ctrl+O and /grouped", async t => {
	initTheme("dark", false);
	const { handlers, resolve, toggle } = await tree(t, []);
	const renderer = resolve("read", () => ({}));
	const reply = (timestamp, thinking) => {
		const message = { role: "assistant", timestamp, content: [{ type: "thinking", thinking }, tool(thinking)] };
		handlers.message_end({ message });
		return new AssistantMessageComponent(message, true);
	};
	const read = id => {
		const ctx = { toolCallId: id, args: { path: `${id}.ts` }, expanded: true };
		const row = renderer.renderCall(ctx.args, plain, ctx);
		renderer.renderResult({ content: [] }, { isPartial: false }, plain, ctx);
		return row;
	};
	const a = reply(1, "first"), one = read("first"), b = reply(2, "second"), two = read("second");
	assert.deepEqual(shown(a), []);
	assert.match(shown(one)[1], /Thought/);
	click(one, 1);
	assert.match(shown(one)[2], /first/);
	for (const row of [a, b]) row.setHideThinkingBlock(false);
	assert.match([a, one, b, two].flatMap(shown).join(""), /first.*Read first.ts.*second.*Read second.ts/);
	for (const row of [a, b]) row.setHideThinkingBlock(true);
	const ctx = { ui: { notify() {} } };
	await toggle("", ctx);
	assert.deepEqual(shown(a), []);
	const native = reply(3, "third"), before = shown(native);
	assert.ok(before.length);
	await toggle("", ctx);
	assert.deepEqual(shown(native), before);
});

test("branch replay and settlement interrupt orphan calls without stale results or idle frames", async t => {
	const { handlers, resolve, replay } = await tree(t, [tool("old")]);
	t.mock.timers.enable({ apis: ["setInterval"] });
	const renderer = resolve("read", () => ({}));
	let frames = 0;
	const ctx = { toolCallId: "old", args: { path: "a" }, expanded: true, executionStarted: false, invalidate: () => frames++ };
	const old = renderer.renderCall(ctx.args, plain, ctx);
	renderer.renderResult({ content: [{ type: "text", text: "old result" }] }, { isPartial: false }, plain, ctx);
	assert.match(shown(old).join(""), /old result/);
	handlers.session_tree({}, replay({ role: "assistant", content: [tool("old")] }));
	const row = renderer.renderCall(ctx.args, plain, ctx);
	assert.match(shown(row).join(""), /interrupted/);
	assert.doesNotMatch(shown(row).join(""), /old result|Waiting/);
	t.mock.timers.tick(300);
	assert.equal(frames, 0);
	handlers.message_end({ message: { role: "assistant", content: [tool("new")] } });
	const next = { ...ctx, toolCallId: "new" };
	const live = renderer.renderCall(ctx.args, plain, next);
	assert.match(shown(live).join(""), /Waiting/);
	renderer.renderResult({ content: [{ type: "text", text: "partial" }] }, { isPartial: true }, plain, next);
	handlers.agent_settled();
	assert.match(shown(live).join(""), /partial.*interrupted/);
	t.mock.timers.tick(300);
	assert.equal(frames, 0);
});

test("malformed chat arguments, subagent help, truncation and todo failures remain readable", async t => {
	initTheme("dark", false);
	const { handlers, resolve } = await tree(t, []);
	for (const [name, args] of [["chat", { action: "dm", to: "joe" }], ["chat", { action: "say", text: 123 }], ["subagent", { action: "help" }]]) {
		const renderer = resolve(name, () => ({}));
		const ctx = { toolCallId: args.action, args, expanded: true, isError: name === "chat" };
		const row = renderer.renderCall(args, plain, ctx);
		renderer.renderResult({ content: [{ type: "text", text: "bad arguments" }] }, { isPartial: false }, plain, ctx);
		assert.match(shown(row).join(""), ctx.isError ? /1 failed.*bad arguments/ : /Read subagent help/);
	}
	const message = { role: "assistant", content: [tool("lost")], stopReason: "length" };
	handlers.message_end({ message });
	assert.match(shown(new AssistantMessageComponent(message, true)).join(""), /truncated/i);
	let definition;
	todo({ on() {}, registerCommand() {}, registerShortcut() {}, registerTool(tool) { definition = tool; } });
	const result = { content: [{ type: "text", text: "Operation aborted" }] };
	assert.match(shown(definition.renderResult(result, {}, plain, { isError: true })).join(""), /todo: Operation aborted/);
	assert.deepEqual(shown(definition.renderResult(result, {}, plain, { isError: false })), []);
});

test("covering the tree pauses live heads without losing running or completed calls", async t => {
	const { resolve, events } = await tree(t, [tool("a")]);
	t.mock.timers.enable({ apis: ["setInterval"] });
	const renderer = resolve("read", () => ({}));
	let frames = 0;
	const ctx = { toolCallId: "a", args: { path: "a.ts" }, executionStarted: true, invalidate: () => frames++ };
	renderer.renderCall(ctx.args, plain, ctx);
	t.mock.timers.tick(120);
	assert.equal(frames, 1);
	events.emit(CHAT_VISIBLE, true);
	renderer.renderCall(ctx.args, plain, ctx);
	t.mock.timers.tick(1200);
	assert.equal(frames, 1);
	events.emit(CHAT_VISIBLE, false);
	t.mock.timers.tick(120);
	assert.equal(frames, 2);
	events.emit(CHAT_VISIBLE, true);
	renderer.renderResult({ content: [] }, { isPartial: false }, plain, ctx);
	events.emit(CHAT_VISIBLE, false);
	t.mock.timers.tick(1200);
	assert.equal(frames, 2);
});

test("first expansion includes the diff the edit result adds to its call component", async t => {
	const { resolve } = await tree(t, [tool("a", "edit")]);
	let diff = "";
	const renderer = resolve("edit", () => ({
		renderCall: () => ({ render: () => ["edit a.ts", diff] }),
		renderResult(result) {
			diff = result.details.diff;
			return { render: () => [] };
		},
	}));
	const context = { toolCallId: "a", args: { path: "a.ts" }, expanded: true };
	const row = renderer.renderCall(context.args, plain, context);
	renderer.renderResult({ details: { diff: "+1 AFTER" } }, { isPartial: false }, plain, context);
	assert.match(row.render(80).join(""), /\+1 AFTER/);
});

test("typing reuses a finished tree until a member, width, theme or open state changes", async t => {
	const { resolve, handlers } = await tree(t, [tool("a"), tool("b")]);
	const renderer = resolve("read", () => ({}));
	const ctx = id => ({ toolCallId: id, args: { path: `${id}.ts` } });
	const row = renderer.renderCall(ctx("a").args, plain, ctx("a"));
	const finish = (id, extra) => renderer.renderResult({ content: [{ type: "text", text: `body ${id}` }] }, { isPartial: false }, plain, { ...ctx(id), ...extra });
	finish("a");
	const tail = renderer.renderCall(ctx("b").args, plain, ctx("b"));
	assert.match(row.render(80).join(""), /Reading b.ts/);
	finish("b");
	assert.deepEqual(shown(row), [" ●  2 tool calls"]);
	click(row, 0);
	const first = row.render(80);
	assert.match(first.join(""), /Read a.ts, b.ts/);
	assert.strictEqual(row.render(80), first);
	handlers.message_end({ message: { role: "user" } });
	assert.strictEqual(row.render(80), first);
	assert.deepEqual(tail.render(80), []);
	assert.notDeepEqual(row.render(10), first);
	assert.deepEqual(row.render(80), first);
	row.handleMouse({ type: "click", button: "left", y: 1 });
	const open = row.render(80);
	assert.match(open.join(""), /body a.*body b/);
	assert.strictEqual(row.render(80), open);
	tail.invalidate();
	assert.notStrictEqual(row.render(80), open);
	finish("b", { isError: true });
	assert.match(row.render(80).join(""), /1 failed/);
	click(row, 0);
	assert.deepEqual(shown(row), [" ●  2 tool calls · 1 failed"]);
});

const click = (row, y) => row.handleMouse({ type: "click", button: "left", y });
const shown = row => row.render(80).map(line => stripTerminalSequences(line.replace(SKIP_MARK, "")));

test("published and explicitly shown blocks center and open only their saved version, including border clicks", async t => {
	const calls = [tool("a", "artifact", { action: "publish" }), tool("b", "artifact", { action: "show" })];
	const { resolve, events } = await tree(t, calls);
	const renderer = resolve("artifact", () => ({}));
	const opened = [];
	events.on(OPEN_ARTIFACT, page => opened.push(page));
	const rows = calls.map(({ id: toolCallId, arguments: args }, i) => {
		const ctx = { toolCallId, args, expanded: true };
		const row = renderer.renderCall(args, plain, ctx);
		const details = { id: "page", version: i + 1, title: "Notes 界", kind: "document", url: "private" };
		renderer.renderResult({ details }, { isPartial: false }, plain, ctx);
		return row;
	});
	for (const [i, row] of rows.entries()) {
		const lines = shown(row);
		assert.equal(lines.length, 4);
		assert.ok(lines.every(s => s.search(/\S/) === 24 && visibleWidth(s) === 56));
		assert.match(lines[1], /\u{F0F58}  Notes 界/u);
		assert.ok(lines[2].includes(`Document · v${i + 1}`));
		const hit = (x, y) => row.handleMouse({ type: "click", button: "left", x, y });
		hit(23, 1); hit(56, 2); hit(i ? 55 : 24, i ? 3 : 0);
		for (const width of [1, 10, 18]) for (const line of row.render(width)) assert.ok(visibleWidth(line.replace(SKIP_MARK, "")) <= width);
	}
	assert.deepEqual(opened, [{ id: "page", version: 1 }, { id: "page", version: 2 }]);
});

test("a lone thought, repeated commands and running tools use concise labels", () => {
	assert.equal(text([{ kind: "thinking", values: [], done: false, elapsedMs: 3000 }]), " ●  Thinking (3s)");
	assert.equal(text([call("bash", { command: "git show a | head; git show b | tail; git diff | head" })]), " ●  1 tool call\n └─ Ran git show ×2, head ×2, tail, git diff");
	assert.equal(text([call("custom", {}, { done: false, fallback: "do not display" })], 24), " ●  1 tool call\n └─ Running custom    0s");
});

test("a folded tree previews one live action, then the last result, with no spinner or time on narrow screens", () => {
	const active = call("read", { path: "漢字.ts" }, { done: false });
	active.elapsedMs = 62_000;
	const last = call("bash", { command: "git status" }, { isError: true });
	const calls = [call("read", { path: "a" }), active, last];
	const preview = width => draw(plain, calls, width).map(row => row.text);
	assert.deepEqual(preview(29), [" ●  3 tool calls · 1 failed", " └─ Reading 漢字.ts     1m02s"]);
	assert.doesNotMatch(preview(16)[1], /1m02s/);
	for (let width = 1; width < 50; width++) for (const row of preview(width)) assert.ok(visibleWidth(row) <= width);
	active.done = true;
	assert.match(preview(40)[1], /└─ ✗ Failed git status/);
});

test("one activity tree retains open results, chat and compaction sections as calls arrive", async t => {
	initTheme("dark", false);
	const { resolve, handlers } = await tree(t, []);
	const theme = liveTheme(), events = new EventEmitter();
	let renderChat;
	chat({ events, on() {}, registerTool() {}, registerShortcut() {}, registerCommand() {}, registerMessageRenderer(_name, render) { renderChat = render; } });
	const compact = {};
	background({ on: (key, fn) => compact[key] = fn });
	const entry = { type: "compaction", id: "compact", summary: "## Goal\nFix the issue.", tokensBefore: 80000, details: { tokensAfter: 9000 } };
	const retained = { type: "message", message: { role: "assistant", content: [tool("first"), tool("second")] } };
	const results = ["first", "second"].map(toolCallId => ({ type: "message", message: { role: "toolResult", toolCallId } }));
	const ctx = { mode: "tui", sessionManager: { getEntry: () => entry, getBranch: () => [retained, ...results, entry], buildContextEntries: () => [entry, retained, ...results] } };
	compact.session_start({}, ctx);
	const renderer = resolve("read", () => ({}));
	const read = (id, replay = false) => {
		if (!replay) handlers.message_end({ message: { role: "assistant", content: [tool(id)] } });
		const context = { toolCallId: id, args: { path: `${id}.rs` } };
		const row = renderer.renderCall(context.args, theme, context);
		renderer.renderResult({ content: [{ type: "text", text: `contents of ${id}` }] }, { isPartial: false }, theme, context);
		return row;
	};
	const row = read("first"); read("second");
	assert.deepEqual(shown(row), [" ●  2 tool calls", " └─ ✓ Read second.rs"]);
	handlers.session_before_compact({}, { ui: { theme } });
	assert.match(shown(row).join(" "), /Compacting context.*Summarizing conversation · 0s/);
	handlers.session_compact({}, ctx);
	let summary = new CompactionSummaryMessageComponent(entry, undefined, 1, [], entry.id);
	const message = { role: "custom", customType: "chat", display: true, timestamp: 3, details: { from: "you", seq: 2, brief: "reply from dev" }, content: "[chat #2 from dev]\nFound the issue." };
	handlers.message_end({ message });
	const notice = new CustomMessageComponent(message, renderChat);
	const third = read("third");
	assert.deepEqual(shown(row), [" ●  3 tool calls · 1 chat · 1 compaction", " └─ ✓ Read third.rs"]);
	for (const other of [summary, notice, third]) assert.deepEqual(shown(other), []);
	const hit = needle => {
		const y = shown(row).findIndex(line => line.includes(needle));
		assert.notEqual(y, -1, shown(row).join("\n"));
		row.handleMouse({ type: "click", button: "left", y, x: 9, width: 80 });
	};
	hit("3 tool calls");
	assert.deepEqual(shown(row).slice(1), [" ├─ 2 tool calls", " ├─ Context compacted · 80k → ~9.0k tokens", " ├─ chat · reply from dev", " └─ 1 tool call"]);
	for (const label of ["2 tool calls", "Read first.rs", "reply from dev", "Context compacted", "Goal"]) hit(label);
	read("fourth");
	const open = shown(row);
	for (const wanted of ["4 tool calls", "contents of first", "Read second.rs", "Found the issue.", "Fix the issue."]) assert.ok(open.some(line => line.includes(wanted)), open.join("\n"));
	assert.doesNotMatch(open.join(""), /contents of second|\[chat/);
	hit("4 tool calls");
	assert.equal(shown(row)[1], " └─ ✓ Read fourth.rs");
	hit("4 tool calls");
	assert.deepEqual(shown(row), open);
	for (const width of [1, 4, 9, 16, 40]) for (const line of row.render(width)) assert.ok(visibleWidth(line.replace(SKIP_MARK, "")) <= width);
	// On a tree jump the summary goes back above the retained tool calls.
	handlers.session_tree({}, ctx);
	summary = new CompactionSummaryMessageComponent(entry, undefined, 1, [], entry.id);
	const first = read("first", true); read("second", true);
	assert.deepEqual(shown(first), []);
	assert.match(shown(summary).join(""), /2 tool calls · 1 compaction/);
	summary.setExpanded(true);
	assert.match(shown(summary).join(""), /Fix the issue.*contents of first.*contents of second/);
	summary.setExpanded(false);
	assert.doesNotMatch(shown(summary).join(""), /contents of second/);
	// A saved chat timestamp is an ISO string. Its native component uses milliseconds.
	ctx.sessionManager.buildContextEntries = () => [{ type: "custom_message", ...message, timestamp: new Date(3).toISOString() }, retained, ...results];
	handlers.session_tree({}, ctx);
	assert.match(shown(new CustomMessageComponent(message, renderChat)).join(""), /2 tool calls · 1 chat/);
	assert.deepEqual(shown(read("first", true)), []);
});

test("clicking the preview keeps its result open across the first notice; failed compaction is counted, cancellation isn't", async t => {
	const { resolve, handlers } = await tree(t, []);
	const renderer = resolve("read", () => ({}));
	handlers.message_end({ message: { role: "assistant", content: [tool("read")] } });
	const ctx = { toolCallId: "read", args: { path: "one.ts" } };
	const row = renderer.renderCall(ctx.args, plain, ctx);
	renderer.renderResult({ content: [{ type: "text", text: "first result" }] }, { isPartial: false }, plain, ctx);
	assert.equal(shown(row)[1], " └─ ✓ Read one.ts");
	click(row, 1);
	assert.match(shown(row).join(" "), /first result/);
	for (const aborted of [true, false]) {
		const reason = aborted ? "threshold" : "overflow";
		handlers.session_before_compact({ reason }, { ui: { theme: plain } });
		assert.ok(shown(row).join("").includes(`Compacting context · ${reason}`));
		handlers.session_compact_failed({ reason, aborted, errorMessage: "not enough space" });
	}
	assert.deepEqual(shown(row), [" ●  1 tool call · 2 compactions · 1 failed", " ├─ 1 tool call", " │  └─ Read one.ts", " │     first result", " ├─ Compaction cancelled · threshold", " └─ Compaction failed · overflow", "    not enough space"]);
	assert.match(row.render(15).join(" "), /not enough.*space/);
});

test("only the growing group stays open; tasks describe live calls, not completed calls", async t => {
	const { resolve, handlers } = await tree(t, []);
	const message = (...content) => handlers.message_end({ message: { role: "assistant", content } });
	const task = status => handlers.message_end({ message: { role: "toolResult", toolName: "todo", details: { tasks: [{ status, activeForm: "Finding the resume path" }] } } });
	const renderer = resolve("grep", () => ({}));
	const ctx = { toolCallId: "a", args: { pattern: "restore_draft" }, executionStarted: false };
	message(tool("a", "grep"));
	const row = renderer.renderCall(ctx.args, plain, ctx);
	assert.match(shown(row)[1], /Waiting · grep/);
	task("in_progress");
	renderer.renderCall(ctx.args, plain, { ...ctx, executionStarted: true, lastComponent: row });
	assert.match(shown(row)[1], /Finding the resume path/);
	task("completed");
	assert.match(shown(row)[1], /Searching for restore_draft/);
	renderer.renderResult({ content: [] }, { isPartial: false }, plain, ctx);
	assert.match(shown(row)[1], /Searched restore_draft/);
	message(tool("c", "codemode"));
	assert.deepEqual(shown(row), [" ●  1 tool call"]);
	click(row, 0);
	assert.match(shown(row)[1], /Searched restore_draft/);
	message(tool("b", "grep"));
	const second = { ...ctx, toolCallId: "b" };
	const next = renderer.renderCall(ctx.args, plain, second);
	renderer.renderResult({ content: [] }, { isPartial: false }, plain, second);
	assert.equal(shown(next).length, 2);
	handlers.agent_settled();
	assert.equal(shown(next).length, 1);
	assert.equal(shown(row).length, 2);
});

test("only a visible success fades for 160ms before folding", async t => {
	initTheme("dark", false);
	const { resolve, handlers } = await tree(t, []);
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
	const theme = liveTheme();
	let frames = 0;
	const ctx = { toolCallId: "a", args: { path: "main.ts" }, invalidate() { frames++; } };
	handlers.message_end({ message: { role: "assistant", content: [tool("a")] } });
	const renderer = resolve("read", () => ({}));
	const row = renderer.renderCall(ctx.args, theme, ctx);
	renderer.renderResult({ content: [] }, { isPartial: false }, theme, ctx);
	assert.match(shown(row)[1], /Read main.ts/);
	handlers.agent_settled();
	for (let i = 0; i < 4; i++) {
		assert.equal(shown(row).length, 2);
		t.mock.timers.tick(40);
	}
	assert.deepEqual(shown(row), [" ●  1 tool call"]);
	t.mock.timers.tick(1000);
	assert.equal(frames, 4);
});

test("codemode opens nested calls, script, linked images and output independently; Ctrl+O opens all", async t => {
	initTheme("dark", false);
	const { resolve, handlers } = await tree(t, [tool("c", "codemode")]);
	const renderer = resolve("codemode", () => ({}));
	const ctx = { toolCallId: "c", args: { code: "return 42;" }, executionStarted: true };
	const theme = liveTheme();
	const row = renderer.renderCall(ctx.args, theme, ctx);
	const calls = [{ name: "read", args: '{"path":"src/a.rs"}', status: "running" }];
	renderer.renderResult({ details: { calls }, content: [] }, { isPartial: true }, theme, ctx);
	assert.match(shown(row)[0], /^ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]  codemode · read/);
	calls[0].status = "ok";
	calls.push({ name: "bash", args: '{"command":"git show a; git show b"}', status: "ok", durationMs: 25 }, { name: "read", args: "b.rs", status: "error", error: "not found" });
	calls[0].id = "c/1";
	const first = { type: "image", data: "YQ==" };
	const second = { type: "image", data: "Yg==" };
	const result = { details: { calls }, content: [
		{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" }, first,
		{ type: "text", text: "before" }, second, { type: "text", text: "after" },
	] };
	handlers.tool_execution_end({ parentToolCallId: "c", toolCallId: "c/1", result: { content: [second, first] } });
	handlers.tool_execution_end({ parentToolCallId: "c", toolCallId: "c/2", result: { content: [second] } });
	Object.assign(result, handlers.tool_result({ toolName: "codemode", toolCallId: "c", ...result }));
	assert.deepEqual(result.details.imageSources, [0, null]);
	ctx.durationMs = 100;
	const slot = renderer.renderResult(result, { isPartial: false }, theme, ctx);
	slot[Symbol.for("pi-config.grouped.images")] = ["linked", "unlinked"].map(label => ({ render: () => [label] }));
	const title = " ⋄  codemode · read ×2 · bash · 1 failed · 0.1s";
	assert.deepEqual(shown(row), [title]);
	assert.ok(row.render(80)[0].includes(theme.fg("error", " ⋄  ")));
	click(row, 0);
	assert.deepEqual(shown(row), [title, " ├─ read a.rs", " ├─ Ran git show ×2 · 25ms", " ├─ read b.rs · failed", " ├─ JavaScript", " └─ Output · 2 lines"]);
	click(row, 5);
	assert.deepEqual(shown(row).slice(-3), ["    before", "    unlinked", "    after"]);
	click(row, 1);
	assert.match(shown(row)[3], /│  linked/);
	click(row, 0);
	assert.deepEqual(shown(row), [title]);
	renderer.renderCall(ctx.args, theme, { ...ctx, expanded: true, lastComponent: row });
	assert.match(shown(row).join(" "), /not found.*return 42;.*before.*unlinked.*after/);
	assert.doesNotMatch(shown(row).join(" "), /Wall time/);
	for (const width of [4, 18]) for (const line of row.render(width)) assert.ok(visibleWidth(line.replace(SKIP_MARK, "")) <= width);
});
