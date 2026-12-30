import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { workerPrompts } from "../extensions/lib/worker-prompts.ts";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { approvalTitle } from "../extensions/bash-highlight.ts";

const guard = { method: "select", title: "Run this command?\n\nnpm test", options: ["Allow", "Deny"] };
const cancelled = { cancelled: true };

function setup(ui) {
	const { handle, cancel } = workerPrompts();
	const replies = [];
	function ask(worker, id, request, hasUI = true) {
		handle(worker, worker.split(":")[0], { hasUI, ui }, { type: "extension_ui_request", id, ...request }, response => replies.push([worker, response]));
	}
	function check(...expected) {
		assert.deepEqual(replies, expected.map(([worker, id, answer]) => [worker, { type: "extension_ui_response", id, ...answer }]));
	}
	return { ask, cancel, check };
}

test("worker prompts: guard waits for an explicit choice; dialogs serialize across workers and reply to their own transport", async () => {
	const first = Promise.withResolvers(), shown = [];
	const { ask, check } = setup({
		select(title, options) { shown.push([title, options]); return shown.length === 1 ? first.promise : options[0]; },
		input(title, placeholder) { shown.push([title, placeholder]); return ""; },
		editor(title, prefill) { shown.push([title, prefill]); return "edited\ntext"; },
	});
	ask("api", "1", guard);
	ask("ui", "1", { method: "confirm", title: "Clear?", message: "All files" });
	ask("api", "2", { method: "input", title: "Name", placeholder: "example" });
	ask("ui", "2", { method: "editor", title: "Notes", prefill: "one\ntwo" });
	await setImmediate();
	assert.deepEqual(shown, [[`Worker api · ${guard.title}`, ["Deny", "Allow"]]]);
	check();
	first.resolve("Allow");
	await setImmediate();
	assert.deepEqual(shown.slice(1), [["Worker ui · Clear?\n\nAll files", ["No", "Yes"]], ["Worker api · Name", "example"], ["Worker ui · Notes", "one\ntwo"]]);
	check(["api", "1", { value: "Allow" }], ["ui", "1", { confirmed: false }], ["api", "2", { value: "" }], ["ui", "2", { value: "edited\ntext" }]);
});

test("approval previews color the shell and embedded Python at the terminal, not the RPC payload or warning", async () => {
	initTheme("dark", false);
	const title = "Run this command?\n\nexport X=1; python <<'END'\nprint('hello')\nEND\nJudge: confirm first";
	assert.equal(approvalTitle(title, "rpc"), title);
	const local = approvalTitle(title, "tui");
	assert.equal(stripTerminalSequences(local), title);
	const lines = local.split("\n");
	assert.match(lines[2], /\x1b\[/);
	assert.match(lines[3], /\x1b\[/);
	assert.equal(lines.at(-1), "Judge: confirm first");
	let question;
	const ui = { select(text, options) { question = text; return options[0]; } };
	workerPrompts().handle("api", "api", { mode: "tui", hasUI: true, ui }, { type: "extension_ui_request", id: "one", ...guard, title }, () => {});
	await setImmediate();
	assert.equal(question, `Worker api · ${local}`);
});

test("worker prompts: Enter never grants a capability or deletes an artifact", async () => {
	const { ask, check } = setup({ select: (_title, options) => options[0] });
	ask("ui", "a", { method: "confirm", title: "Allow live commands?", message: "run" });
	ask("ui", "b", { method: "select", title: "Delete?", options: ["Delete", "Cancel"] });
	ask("ui", "c", { method: "select", title: "Publish?", options: ["Publish"] });
	await setImmediate();
	check(["ui", "a", { confirmed: false }], ["ui", "b", { value: "Cancel" }], ["ui", "c", cancelled]);
});

test("worker prompts: abort drops visible and queued requests, not a new worker with the same name", async () => {
	const late = Promise.withResolvers(), signals = [];
	const { ask, cancel, check } = setup({
		select(_title, _options, { signal }) { signals.push(signal); return signals.length === 1 ? late.promise : "Deny"; },
	});
	ask("api:1", "a", guard);
	ask("api:1", "b", guard);
	ask("api:2", "a", guard);
	cancel("api:1");
	await setImmediate();
	assert.deepEqual(signals.map(signal => signal.aborted), [true, false]);
	late.resolve("Allow");
	await setImmediate();
	check(["api:1", "a", cancelled], ["api:1", "b", cancelled], ["api:2", "a", { value: "Deny" }]);
});

test("worker prompts: timeout includes queue time; late answers from editors or timed-out UI are ignored", async t => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
	const editor = Promise.withResolvers(), late = Promise.withResolvers(), shown = [];
	const { ask, cancel, check } = setup({
		editor() { return editor.promise; },
		select(_title, _options, opts) { shown.push(opts); return late.promise; },
	});
	ask("ui", "a", { method: "editor", title: "Notes" });
	ask("api", "b", { ...guard, timeout: 10 });
	ask("api", "c", { ...guard, timeout: 50 });
	t.mock.timers.tick(20);
	check(["api", "b", cancelled]);
	cancel("ui");
	await setImmediate();
	assert.deepEqual(shown.map(opts => opts.timeout), [30]);
	t.mock.timers.tick(30);
	assert.ok(shown[0].signal.aborted);
	editor.resolve("not for a new worker");
	late.resolve("Allow");
	await setImmediate();
	check(["api", "b", cancelled], ["ui", "a", cancelled], ["api", "c", cancelled]);
});

test("worker prompts: ignore status updates, cancel unavailable, unsupported, malformed or failed dialogs", async () => {
	let calls = 0;
	const { ask, check } = setup({
		select(_title, options) { if (options.includes("Yes")) throw new Error("UI closed"); calls++; return "not an option"; },
		input() { return undefined; },
	});
	for (const method of ["notify", "setStatus", "setTitle", "setWidget", "set_editor_text"]) ask("ui", method, { method });
	ask("ui", "a", guard, false);
	ask("ui", "b", { method: "custom", title: "Unsupported" });
	ask("ui", "c", { ...guard, options: [null] });
	ask("ui", "d", { ...guard, title: "\x1b[2J" });
	ask("ui", "e", guard);
	ask("ui", "f", { method: "confirm", title: "Clear?", message: "Everything" });
	ask("ui", "g", { method: "input", title: "Name" });
	await setImmediate();
	assert.equal(calls, 1);
	check(...Array.from("abcdefg", id => ["ui", id, cancelled]));
});
