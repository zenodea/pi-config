import assert from "node:assert/strict";
import { test } from "node:test";
import { takeBackOnEscape } from "../extensions/lib/take-back.ts";

const text = "Same prompt.\nSecond line.";
const user = (id) => ({ id, type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (content = [], stopReason = "aborted") => ({ role: "assistant", content, stopReason });
function fixture(input = {}, { captureDraft, navigation } = {}) {
	const events = {}, commands = {}, jumps = [];
	const rows = [user("earlier")];
	let settled, handler, busy = true, draft = "", queued = false, aborts = 0;
	const ctx = { mode: "tui", ui: { getEditorText: () => draft, setEditorText: text => { draft = text; } }, sessionManager: { getLeafId: () => rows.at(-1)?.id, getBranch: () => [...rows] },
		isIdle: () => !busy, hasPendingMessages: () => queued, abort: () => aborts++, waitForIdle: () => new Promise(ok => { settled = ok; }),
		navigateTree: async id => { jumps.push(id); return navigation?.(ctx) ?? { cancelled: false }; },
	};
	const esc = takeBackOnEscape({ on: (name, fn) => events[name] = fn, registerCommand: (name, cmd) => commands[name] = cmd,
		sendUserMessage: (command, options) => { assert.equal(options.expandPromptTemplates, true); handler = commands[command.slice(1)].handler("", ctx); },
	}, captureDraft);
	events.input({ source: "interactive", text, ...input }, ctx);
	events.before_agent_start({ messageType: "user", prompt: text }, ctx);
	return { esc: () => esc(ctx), events, rows, jumps, aborts: () => aborts, draft: t => { draft = t; }, queued: () => { queued = true; },
		async settle(aborted = true) { busy = false; events.agent_settled({ aborted }, ctx); settled?.(); await handler; },
	};
}

test("one early Escape aborts once and rewinds only the latest identical prompt after settlement", async () => {
	const f = fixture();
	f.events.message_update({ message: assistant([{ type: "text", text: "" }]) });
	assert.ok(f.esc()); assert.ok(f.esc()); assert.equal(f.aborts(), 1);
	f.rows.push(user("current"), { id: "abort", type: "message", message: assistant() });
	assert.deepEqual(f.jumps, []);
	await f.settle(); assert.deepEqual(f.jumps, ["current"]); assert.equal(f.esc(), false);
});

test("cancelled navigation or a different editor draft never reopens comments", async () => {
	for (const [cancelled, editorText] of [[true, text], [false, "new draft"]]) {
		let restoreCalls = 0;
		const f = fixture({}, { captureDraft: () => () => { restoreCalls++; return "restored"; }, navigation: ctx => {
			ctx.ui.setEditorText(editorText); return { cancelled };
		} });
		f.rows.push(user("current")); assert.ok(f.esc()); await f.settle();
		assert.deepEqual(f.jumps, ["current"]);
		assert.equal(restoreCalls, 0);
	}
});

test("after any actual output, tool start, or normal completion Escape belongs to the editor", () => {
	for (const content of [[{ type: "thinking", thinking: "one thought" }], [{ type: "text", text: "H" }], [{ type: "toolCall", name: "read" }]]) {
		const f = fixture(); f.events.message_update({ message: assistant(content) }); assert.equal(f.esc(), false);
	}
	for (const end of [e => e.tool_execution_start(), e => e.message_end({ message: assistant([], "stop") })]) {
		const f = fixture(); end(f.events); assert.equal(f.esc(), false);
	}
});

test("queued, injected or image input and an existing draft aren't taken back", () => {
	for (const input of [{ streamingBehavior: "steer" }, { source: "extension" }, { source: "rpc" }, { images: [{}] }]) assert.equal(fixture(input).esc(), false);
	const f = fixture(); f.draft("next thought"); assert.equal(f.esc(), false); f.draft(""); f.queued(); assert.equal(f.esc(), false);
});

test("a late reply, a new draft, session changes or a missing submission cannot rewind history", async () => {
	for (const race of [f => f.events.message_update({ message: assistant([{ type: "text", text: "Late" }]) }),
		f => f.draft("new draft"), f => f.events.session_tree(), f => f.rows.pop()]) {
		const f = fixture(); f.rows.push(user("current")); assert.ok(f.esc()); race(f); await f.settle(); assert.deepEqual(f.jumps, []);
	}
	const f = fixture(); f.rows.push(user("current")); assert.ok(f.esc()); await f.settle(false); assert.deepEqual(f.jumps, []);
});
