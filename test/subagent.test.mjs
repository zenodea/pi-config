// The children here are real: each is a pi in a tab of a Rex session the harness makes for the test.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { hasRex, lastReply, startPi, toolResults } from "./harness.mjs";

const isChild = (request) => request.system.includes("<subagent_role>");
/** A prompt I typed, as opposed to what arrived through the chat. */
const typed = (last) => last.role === "user" && !last.text.includes("[chat");
const inRex = { rex: true };

test("subagent: a child runs in its own Rex tab and its report comes back through the chat", { skip: !hasRex }, async () => {
	const seen = { childTools: [], childSystem: "" };
	const pi = await startPi((request) => {
		if (isChild(request)) {
			seen.childTools = request.tools;
			seen.childSystem = request.system;
			return { text: `Outcome: succeeded\nI was asked: ${request.last.text}` };
		}
		const { last } = request;
		if (last.text.includes("report from worker")) return { text: `FINAL ${last.text}` };
		if (typed(last)) return { tool: "subagent", args: { action: "message", agent: "worker", message: "count the files", instructions: "be brief", tier: "quick" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "waiting is over" };
	}, inRex);
	try {
		const events = await pi.run("go");
		const results = toolResults(events, "subagent");
		assert.match(results[0].text, /Started subagent 'worker' in its own tab/);
		assert.equal(results[0].details.thinking, "low");
		assert.match(results[1].text, /A subagent report arrived/);
		assert.match(lastReply(events), /^FINAL \[chat #2 report from worker@.{4} to main\]\nOutcome: succeeded\nI was asked: \[chat #1 from main@.{4} to worker\]\ncount the files$/);
		assert.ok(seen.childTools.includes("chat"), "a child is a member of the chat");
		assert.ok(!seen.childTools.includes("subagent"), "a child must not get the subagent tool");
		assert.match(seen.childSystem, /<subagent_instructions>\nbe brief/);
	} finally {
		await pi.close();
	}
});

test("subagent: status, a second message, and close", { skip: !hasRex }, async () => {
	let step = 0;
	const pi = await startPi((request) => {
		if (isChild(request)) return { text: `Outcome: succeeded\n${request.last.text}` };
		const { last } = request;
		if (typed(last)) {
			step++;
			if (step === 1) return { tool: "subagent", args: { action: "message", agent: "a", message: "first" } };
			if (step === 2) return { tool: "subagent", args: { action: "message", agent: "a", message: "second" } };
			if (step === 3) return { tool: "subagent", args: { action: "status" } };
			if (step === 4) return { tool: "subagent", args: { action: "close", agent: "a" } };
			return { tool: "subagent", args: { action: "status" } };
		}
		if (last.text.includes("Started subagent") || last.text.includes("Sent a message")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	}, inRex);
	try {
		await pi.run("one");
		const second = await pi.run("two");
		assert.match(toolResults(second, "subagent")[0].text, /Sent a message to subagent 'a'/);
		assert.ok(second.some((event) => event.type === "message_end" && /Outcome: succeeded\\n\[chat #3 from main@.{4} to a\]\\nsecond/.test(JSON.stringify(event.message))));
		assert.match(toolResults(await pi.run("three"), "subagent")[0].text, /^a: idle — first \[fake\/fake-model\]$/);
		assert.match(toolResults(await pi.run("four"), "subagent")[0].text, /Closed subagent 'a'/);
		assert.equal(toolResults(await pi.run("five"), "subagent")[0].text, "You have no subagents.");
	} finally {
		await pi.close();
	}
});

test("subagent: stop ends the child's run, and a stopped run reports nothing", { skip: !hasRex }, async () => {
	let step = 0;
	const pi = await startPi((request) => {
		// The child would take ten seconds to answer: it is stopped first.
		if (isChild(request)) return { text: "Outcome: succeeded", delay: 10_000 };
		const { last } = request;
		if (typed(last)) {
			step++;
			if (step === 1) return { tool: "subagent", args: { action: "message", agent: "slow", message: "think hard" } };
			return { tool: "subagent", args: { action: "stop", agent: "slow" } };
		}
		if (last.text.includes("Stopped subagent")) return { tool: "subagent", args: { action: "wait" } };
		if (last.text.includes("No subagent is working")) return { tool: "subagent", args: { action: "status" } };
		return { text: "done" };
	}, inRex);
	try {
		await pi.run("one");
		// Give the child's pi time to start and send its request to the model.
		await new Promise((resolve) => setTimeout(resolve, 4000));
		const results = toolResults(await pi.run("two"), "subagent");
		assert.match(results[0].text, /Stopped subagent 'slow'/);
		assert.match(results[1].text, /No subagent is working and no report is waiting/);
		assert.match(results[2].text, /^slow: idle — think hard/);
	} finally {
		await pi.close();
	}
});

test("subagent: worktree new gives the child its own checkout and branch", { skip: !hasRex }, async () => {
	const seen = { cwd: "" };
	let step = 0;
	const pi = await startPi((request) => {
		if (isChild(request)) {
			seen.cwd = /Current working directory: (.*)/.exec(request.system)?.[1] ?? request.system;
			return { text: "Outcome: succeeded" };
		}
		const { last } = request;
		if (typed(last)) {
			step++;
			if (step === 1) return { tool: "subagent", args: { action: "message", agent: "parser", message: "edit", worktree: "new" } };
			return { tool: "subagent", args: { action: "close", agent: "parser" } };
		}
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	}, inRex);
	try {
		const git = (...args) => execFileSync("git", ["-C", pi.cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
		git("init", "-q");
		git("commit", "-q", "--allow-empty", "-m", "start");
		const first = await pi.run("one");
		assert.match(toolResults(first, "subagent")[0].text, /It works in .*project-wt\/parser on branch pi\/parser\./);
		assert.ok(existsSync(`${pi.cwd}-wt/parser`));
		assert.match(seen.cwd, /project-wt\/parser/);
		assert.match(toolResults(await pi.run("two"), "subagent")[0].text, /Removed its worktree; branch pi\/parser keeps its commits\./);
		assert.ok(!existsSync(`${pi.cwd}-wt/parser`));
		assert.match(git("branch", "--list", "pi/parser"), /pi\/parser/);
	} finally {
		await pi.close();
	}
});

test("subagent: a profile sets the child's tools and adds its prompt", { skip: !hasRex }, async () => {
	const seen = { tools: [], system: "" };
	const pi = await startPi(
		(request) => {
			if (isChild(request)) {
				seen.tools = request.tools;
				seen.system = request.system;
				return { text: "Outcome: succeeded" };
			}
			const { last } = request;
			if (typed(last)) return { tool: "subagent", args: { action: "message", agent: "r", message: "look", profile: "reader" } };
			if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "done" };
		},
		{ ...inRex, files: { "agent/agents/reader.md": "---\ndescription: reads only\ntools: read, ls\n---\nYou only read files.\n" } },
	);
	try {
		await pi.run("go");
		assert.deepEqual([...seen.tools].sort(), ["ls", "read"]);
		assert.match(seen.system, /You only read files\./);
	} finally {
		await pi.close();
	}
});

test("subagent: outside Rex the tool says so instead of starting anything", async () => {
	const pi = await startPi((request) => (request.last.role === "user" ? { tool: "subagent", args: { action: "message", agent: "w", message: "go" } } : { text: "done" }));
	try {
		const [result] = toolResults(await pi.run("go"), "subagent");
		assert.equal(result.isError, true);
		assert.match(result.text, /this pi is not running inside Rex/);
	} finally {
		await pi.close();
	}
});
