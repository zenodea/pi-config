import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { describe, draw } from "../extensions/lib/grouped.ts";
import { CHAT_VISIBLE } from "../extensions/lib/status-line.ts";

const plain = { fg: (_color, text) => text, bold: (text) => text };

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
			"● 17 tool calls · 1 failed",
			"├ Searched cache_warm",
			"├ Read interactive-mode.js, fork_picker.zig, sessions.zig, session.zig",
			"├ Searched thinking, normalizeName(, seedBranchCopy +5 more",
			"├ Edited src/session.zig +58 / -18",
			"├ Edited src/sessions.zig +3 / -1",
			"├ Ran git add, git commit, lodestar inbox +2 more",
			"└ Exited 1 zig fmt, zig build test",
		].join("\n"),
	);
	assert.equal(text([edit("src/session_report.zig", 1, 0)]), "● 1 tool call\n└ Edited src/session_report.zig +1");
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
	let resolve;
	const handlers = {}, events = new EventEmitter();
	grouped({ events, on: (name, fn) => { handlers[name] = fn; }, registerToolRenderer: fn => { resolve = fn; }, registerCommand() {} });
	t.after(handlers.session_shutdown);
	handlers.session_start({}, { sessionManager: { getBranch: () => [{ type: "message", message: { role: "assistant", content } }] } });
	return { resolve, handlers, events };
}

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
	assert.match(row.render(80).join(""), /Running/);
	finish("b");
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
});
