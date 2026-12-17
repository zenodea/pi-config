import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, draw } from "../extensions/lib/grouped.ts";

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
