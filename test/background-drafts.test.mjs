import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { buildSessionProjection, CompactionSummaryMessageComponent, estimateTokens, initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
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
		sessionManager: {
			getSessionId: () => "one", getBranch: () => entries.slice(), getEntry: id => entries.find(e => e.id === id),
			buildSessionProjection: () => buildSessionProjection(entries),
		},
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
	assert.match(first.context, /Aim for 2–4k tokens total/);
	first.resolve(reply("earlier history"));
	await setImmediate();
	const second = f.calls[1];
	assert.match(second.context, /current task/);
	assert.match(second.context, /tool result/);
	assert.match(second.context, /Aim for 2–4k tokens total/);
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

test("Codex summaries do not reuse the conversation's cache or routing ID", async () => {
	const f = fixture();
	f.ctx.model.api = f.entries.at(-1).message.api = "openai-codex-responses";
	f.start();
	f.calls[0].resolve(reply("first"));
	await setImmediate();
	f.calls[1].resolve(reply("second"));
	assert.ok((await f.apply()).compaction);
	for (const { options } of f.calls) {
		assert.equal(options.cacheRetention, "none");
		assert.notEqual(options.sessionId, f.ctx.sessionManager.getSessionId());
	}
});

test("a short inventory preserves last-read order before a later draft reaches the cutoff", async () => {
	const f = fixture();
	const calls = f.entries[4].message.content;
	const tool = (path, name = "read") => ({ type: "toolCall", name, id: path, arguments: { path } });
	calls.push(tool("z"), tool("a"), tool("demo.ts"), tool("edited"), tool("edited", "edit"));
	f.start();
	f.calls[0].resolve(reply("first"));
	await setImmediate();
	f.calls[1].resolve(reply("second"));
	const { compaction } = await f.apply();
	assert.deepEqual(compaction.details.readFiles, ["z", "a", "demo.ts"]);
	f.add({ type: "compaction", ...compaction });
	f.emit("session_compact", { fromExtension: true });
	const paths = Array.from({ length: 13 }, (_, i) => `file${i}`);
	f.add({ type: "message", message: { role: "user", content: "new" } });
	f.add({ type: "message", message: { ...f.entries[4].message, content: [...paths.map(p => tool(p)), tool("a")] } });
	f.add({ type: "message", message: f.entries[6].message });
	f.start();
	f.calls[2].resolve(reply("third"));
	await setImmediate();
	f.calls[3].resolve(reply("fourth"));
	const next = await f.apply({ preparation: { firstKeptEntryId: f.entries.at(-1).id, tokensBefore: 10100, settings } });
	assert.deepEqual(next.compaction.details.readFiles, ["z", "demo.ts", ...paths, "a"]);
	assert.doesNotMatch(next.compaction.summary, /^z$/m);
	assert.match(next.compaction.summary, /<modified-files>\nedited\n<\/modified-files>\n\n\[1 other read-only paths/);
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

test("folded compactions use saved counts, click opens sections and Ctrl+O reveals every body", () => {
	initTheme("dark");
	const f = fixture();
	f.ctx.mode = "tui";
	f.emit("session_start");
	const summary = "## Goal\nKeep **figures**.\n\n## Progress\n```md\n## Not a heading\n```\n\n---\n\n**Turn Context (split turn):**\n\n## Task\nFinish this.\n\n<read-files>\na.rs\n</read-files>\n\n<modified-files>\nb.rs\n</modified-files>";
	const entry = { type: "compaction", summary, firstKeptEntryId: "6", tokensBefore: 80_000 };
	f.add(entry);
	f.add({ ...entry, details: { tokensAfter: 22_000 } });
	const component = id => new CompactionSummaryMessageComponent(entry, undefined, 1, [], id);
	const render = c => c.render(80).map(line => stripTerminalSequences(line).trim()).join("\n");
	assert.equal(render(component("7")), "≡  Context compacted · from 80k tokens");
	const c = component("8");
	const click = y => c.handleMouse({ type: "click", button: "left", x: 2, y, width: 80 });
	assert.equal(render(c), "≡  Context compacted · 80k → ~22k tokens");
	click(0);
	assert.deepEqual(render(c).split("\n").slice(1), ["├  Goal", "├  Progress", "├  Turn context", "└  Files"]);
	click(1);
	assert.match(render(c), /Keep figures/);
	assert.doesNotMatch(render(c), /Not a heading|Finish this|a.rs/);
	c.setExpanded(true);
	assert.match(render(c), /Not a heading[\s\S]*Finish this[\s\S]*Read\na.rs[\s\S]*Modified\nb.rs/);
	assert.equal(c.message.summary, summary);

	// Foreground Pi compactions have already been persisted without an estimate.
	f.add(entry);
	f.emit("session_compact", { fromExtension: false, compactionEntry: f.entries[7] });
	const after = f.ctx.sessionManager.buildSessionProjection().messages.reduce((n, m) => n + estimateTokens(m), 0);
	assert.equal(render(component()), `≡  Context compacted · 80k → ~${after} tokens`);
	assert.equal(render(component("7")), "≡  Context compacted · from 80k tokens");
});

test("virtual or mismatched physical providers do not get speculative copies of history", () => {
	for (const patch of [{ api: "pi-virtual" }, { provider: "other" }, { id: "other" }]) {
		const f = fixture(); Object.assign(f.ctx.model, patch); f.start();
		assert.equal(f.calls.length, 0);
	}
});
