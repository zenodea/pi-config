import assert from "node:assert/strict";
import { test } from "node:test";
import { lastReply, startPi } from "./harness.mjs";

// Pi's fake model has a 128k window. Each prompt alone fills the recent tail,
// so a fresh summary at 100k would discard turns that the draft didn't see.
const compaction = { modelOverrides: { "fake/fake-model": { reserveTokens: 28_000, keepRecentTokens: 128 } } };
const prompt = name => name.padEnd(640, ".");
const totals = { history: 70_000, below: 89_999, start: 90_001, during: 95_000, edge: 100_000 };

async function session(t, firstSummary, settings = {}) {
	const started = Promise.withResolvers();
	const summaries = [];
	const pi = await startPi(({ last, tools }) => {
		if (!tools.length) {
			summaries.push(last.text);
			started.resolve();
			if (summaries.length === 1 && firstSummary) return firstSummary;
			return { text: "native summary" };
		}
		if (last.role === "tool") return { text: "finished" };
		if (last.text === prompt("cross")) return { tool: "read", args: { path: "new.txt" }, totalTokens: 100_001 };
		const name = last.text.split(".")[0];
		return { text: `reply to ${name}`, totalTokens: totals[name] };
	}, { settings: { compaction, ...settings }, files: { "new.txt": "fresh evidence" } });
	t.after(async () => {
		await pi.close();
		assert.deepEqual(pi.events.filter(e => e.type === "extension_error"), []);
	});
	const run = name => pi.run(prompt(name));
	await run("history");
	await run("below");
	await run("start");
	if (firstSummary) {
		const timer = setTimeout(() => started.reject(new Error("no draft request at 90,001 tokens")), 5000);
		await started.promise.finally(() => clearTimeout(timer));
	}
	return { pi, run, summaries };
}

test("a draft runs beside new turns, then replaces only its original prefix when a tool crosses Pi's threshold", async t => {
	const draft = Promise.withResolvers();
	const { pi, run, summaries } = await session(t, draft.promise);
	assert.ok(summaries[0].includes(prompt("below")));
	assert.ok(!summaries[0].includes(prompt("start")));
	assert.equal(lastReply(await run("during")), "reply to during");
	draft.resolve({ text: "prepared summary", totalTokens: 5432 });
	await run("edge");
	assert.ok(!pi.events.some(e => e.type === "compaction_start"));

	assert.equal(lastReply(await run("cross")), "finished");
	assert.equal(summaries.length, 1);
	const { entries } = await pi.request({ type: "get_entries" });
	const saved = entries.find(e => e.type === "compaction");
	assert.equal(saved.fromHook, true);
	assert.equal(saved.summary, "prepared summary");
	assert.equal(saved.firstKeptEntryId, entries.find(e => e.message?.content?.[0]?.text === prompt("start")).id);
	assert.ok(saved.tokensBefore > 100_000);
	assert.equal(saved.details.tokensAfter, pi.events.find(e => e.type === "compaction_end").result.estimatedTokensAfter);
	assert.ok(saved.details.tokensAfter > 0 && saved.details.tokensAfter < saved.tokensBefore);
	assert.equal(saved.usage.totalTokens, 5432);
	const { tokens } = await pi.request({ type: "get_session_stats" });
	assert.equal(tokens.total, entries.reduce((sum, e) => sum + (e.message?.usage?.totalTokens ?? 0), 5432));

	const { messages } = await pi.request({ type: "get_messages" });
	assert.deepEqual(messages.filter(m => m.role === "user").map(m => m.content[0].text), ["start", "during", "edge", "cross"].map(prompt));
	const result = messages.findIndex(m => m.role === "toolResult");
	assert.equal(messages[result].content[0].text, "fresh evidence");
	assert.equal(messages[result - 1].content[0].id, messages[result].toolCallId);
});

test("a read-only worker can start a split draft and continue tools within a single user request", async t => {
	const started = Promise.withResolvers(), finish = Promise.withResolvers();
	let summaries = 0, reads = 0;
	const pi = await startPi(({ tools, last }) => {
		if (!tools.length) {
			if (++summaries === 1) { started.resolve(); return finish.promise; }
			return { text: "turn prefix" };
		}
		if (last.text === "history") return { text: "earlier answer", totalTokens: 70_000 };
		if (reads === 2) return { text: "finished" };
		// The first tool result, not the reported 89,999 tokens, crosses the preparation mark.
		return { tool: "read", args: { path: "evidence.txt" }, totalTokens: ++reads === 1 ? 89_999 : 100_001 };
	}, { settings: { compaction }, args: ["--tools", "read"], files: { "evidence.txt": "abc".repeat(300) } });
	t.after(() => pi.close());
	await pi.run("history");
	const run = pi.run("take two measurements");
	await pi.until(e => e.type === "compaction_start", { ms: 5000 });
	await started.promise;
	assert.equal(reads, 2);
	finish.resolve({ text: "prepared history" });
	const events = await run;
	assert.equal(lastReply(events), "finished");
	const { entries } = await pi.request({ type: "get_entries" });
	const saved = entries.find(e => e.type === "compaction");
	assert.equal(saved.details.background, true);
	assert.match(saved.summary, /prepared history[\s\S]*turn prefix/);
	assert.equal(saved.usage.totalTokens, 2200);
	assert.equal(summaries, 2);
	assert.deepEqual(pi.events.filter(e => e.type === "extension_error"), []);
});

test("Pi waits for a draft still running at the threshold instead of starting another summary", async t => {
	const draft = Promise.withResolvers();
	const { pi, run, summaries } = await session(t, draft.promise);
	const crossing = run("cross");
	await pi.until(e => e.type === "compaction_start");
	draft.resolve({ text: "late draft" });
	const events = await crossing;
	assert.equal(summaries.length, 1);
	assert.equal(events.find(e => e.type === "compaction_end").result.summary, "late draft");
});

test("backgroundCompaction: false leaves Pi's ordinary threshold compaction enabled", async t => {
	const { pi, run, summaries } = await session(t, undefined, { backgroundCompaction: false });
	await run("cross");
	assert.equal(summaries.length, 1);
	assert.ok(summaries[0].includes(prompt("start")));
	const { entries } = await pi.request({ type: "get_entries" });
	assert.equal(entries.find(e => e.type === "compaction").fromHook, false);
});

test("disabling Pi auto-compaction also prevents speculative requests", async t => {
	const { pi, run, summaries } = await session(t, undefined, { compaction: { ...compaction, enabled: false } });
	await run("cross");
	assert.deepEqual(summaries, []);
	assert.ok(!pi.events.some(e => e.type === "compaction_start"));
});

test("manual compaction uses the user's instructions instead of the draft", async t => {
	const { pi, summaries } = await session(t, { text: "unused draft" });
	const result = await pi.request({ type: "compact", customInstructions: "Remember the release date" });
	assert.equal(result.summary, "native summary");
	assert.match(summaries[1], /Remember the release date/);
});

test("a failed background summary falls back to Pi at the threshold", async t => {
	// Pi rejects tool calls in summaries.
	const { run, summaries } = await session(t, { tool: "read", args: { path: "new.txt" } });
	const events = await run("cross");
	assert.equal(summaries.length, 2);
	assert.ok(summaries[1].includes(prompt("start")));
	assert.equal(events.find(e => e.type === "compaction_end").result.summary, "native summary");
});
