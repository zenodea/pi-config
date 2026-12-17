import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import background from "../extensions/background-compaction.ts";

// Exercise Pi's real cut-point selection, serialization and split summarizer, but
// control navigation and the timing of each provider response independently.
const settings = { enabled: true, reserveTokens: 1000, keepRecentTokens: 32 };
const usage = { input: 9, output: 1, totalTokens: 10, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = (text, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason, usage });
function fixture() {
	const handlers = {}, calls = [], entries = [], unused = [];
	const config = { compaction: settings };
	const model = { id: "local", provider: "a", api: "fake", contextWindow: 11_000, reasoning: true };
	const add = e => entries.push({ id: String(entries.length), parentId: entries.at(-1)?.id ?? null, timestamp: new Date().toISOString(), ...e });
	const message = m => add({ type: "message", message: m });
	message({ role: "user", content: "original" });
	message({ ...reply("private"), provider: "a", model: "local", api: "fake" });
	add({ type: "context_edit", targetId: "1", replacement: { content: "revised" } });
	message({ role: "user", content: "current task" });
	message({ ...reply(""), content: [{ type: "toolCall", id: "tool", name: "read", arguments: { path: "demo.ts" } }], stopReason: "toolUse", provider: "a", model: "local", api: "fake" });
	message({ role: "toolResult", toolName: "read", toolCallId: "tool", content: [{ type: "text", text: "tool result" }] });
	message({ ...reply("tail".repeat(40)), provider: "a", model: "local", api: "fake" });
	const ctx = {
		model, getContextUsage: () => ({ tokens: 9000 }),
		sessionManager: { getSessionId: () => "one", getBranch: () => entries.slice() },
		modelRegistry: { streamSimple(model, context, options) {
			const request = Promise.withResolvers();
			calls.push({ ...request, model, context: JSON.stringify(context), options });
			return { result: () => request.promise };
		} },
	};
	background({ on: (name, handler) => { handlers[name] = handler; }, getSettings: () => config, getThinkingLevel: () => "high", appendUsage: r => unused.push(r) });
	const emit = (name, event = {}) => handlers[name](event, ctx);
	const start = () => emit("turn_start");
	const controller = new AbortController();
	const apply = (changes = {}) => emit("session_before_compact", {
		branchEntries: entries.slice(), reason: "threshold", signal: controller.signal,
		preparation: { firstKeptEntryId: "6", tokensBefore: 10_101, settings }, ...changes,
	});
	return { start, apply, calls, ctx, config, emit, entries, add, controller, unused };
}

test("split drafts use edited history, the selected model and both usage records exactly once", async () => {
	const f = fixture();
	f.start(); f.start();
	assert.equal(f.calls.length, 1);
	const [first] = f.calls;
	assert.match(first.context, /revised/);
	assert.doesNotMatch(first.context, /private|current task/);
	assert.equal(first.model, f.ctx.model);
	assert.equal(first.options.reasoning, "high");
	first.resolve(reply("earlier history"));
	await setImmediate();
	const second = f.calls[1];
	assert.match(second.context, /current task/);
	assert.match(second.context, /tool result/);
	assert.doesNotMatch(second.context, /tailtail/);
	second.resolve(reply("current progress"));
	const { compaction } = await f.apply();
	assert.match(compaction.summary, /earlier history[\s\S]+current progress/);
	assert.deepEqual(compaction.details.readFiles, ["demo.ts"]);
	assert.equal(compaction.firstKeptEntryId, "6");
	assert.equal(compaction.usage.totalTokens, 20);
	// Pi can report the first match by text even when it just committed a newer copy.
	const older = { type: "compaction", ...compaction, firstKeptEntryId: "0" };
	f.add(older);
	f.add({ type: "compaction", ...compaction });
	f.emit("session_compact", { fromExtension: true, compactionEntry: older });
	f.emit("session_shutdown");
	assert.equal(f.unused.length, 0);
});

test("a stale session, model, branch, new context edit or disabled setting cannot publish an in-flight draft", async () => {
	for (const invalidate of [
		f => { f.ctx.sessionManager.getSessionId = () => "two"; },
		f => { f.ctx.model = { ...f.ctx.model, provider: "b" }; },
		f => { f.entries.at(-1).id = "another-leaf"; },
		f => f.add({ type: "context_edit", targetId: "1", replacement: null }),
		f => { f.config.backgroundCompaction = false; },
		f => f.add({ type: "message", message: { role: "user", content: "x".repeat(50_000) } }),
	]) {
		const f = fixture(); f.start();
		f.calls[0].resolve(reply("first"));
		await setImmediate();
		const pending = f.apply();
		invalidate(f);
		f.calls[1].resolve(reply("last"));
		assert.equal(await pending, undefined);
	}
});

test("cancelling a pending compaction releases Pi even if the provider ignores abort", { timeout: 2000 }, async () => {
	for (const cancel of [f => f.controller.abort(), ...["session_shutdown", "model_select", "session_tree", "thinking_level_select"].map(name => f => f.emit(name))]) {
		const f = fixture(); f.start();
		const pending = f.apply();
		cancel(f);
		assert.equal(await pending, undefined);
		assert.ok(f.calls[0].options.signal.aborted);
		f.calls[0].resolve(reply("late"));
		await setImmediate();
		assert.equal(f.calls.length, 1);
	}
});

test("incomplete, blank and overflow drafts defer to Pi and report unused work once", async () => {
	for (const response of [reply(""), reply("partial", "length"), reply("failed", "error"), reply("ok")]) {
		const f = fixture(); f.start();
		f.calls[0].resolve(response);
		await setImmediate();
		assert.equal(await f.apply(response.content[0].text === "ok" ? { reason: "overflow" } : {}), undefined);
		f.emit("session_compact_failed");
		assert.equal(f.unused.length, 1);
		assert.equal(f.unused[0].usage.totalTokens, 10);
	}
});

test("if another hook cancels or replaces a valid offer, its cost is still recorded once", async () => {
	for (const terminal of ["session_compact_failed", "session_compact"]) {
		const f = fixture(); f.start();
		f.calls[0].resolve(reply("first"));
		await setImmediate();
		f.calls[1].resolve(reply("second"));
		assert.ok((await f.apply()).compaction);
		f.emit(terminal, { fromExtension: true, compactionEntry: { summary: "different" } });
		f.emit("session_shutdown");
		assert.equal(f.unused.reduce((n, r) => n + r.usage.totalTokens, 0), 20);
	}
});

test("virtual or mismatched physical providers do not get speculative copies of history", () => {
	for (const patch of [{ api: "pi-virtual" }, { provider: "other" }, { id: "other" }]) {
		const f = fixture(); Object.assign(f.ctx.model, patch); f.start();
		assert.equal(f.calls.length, 0);
	}
});
