// The children here are real: each is a pi in a tab of a Rex session the harness makes for the test.

import assert from "node:assert/strict";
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
		if (typed(last)) return { tool: "subagent", args: { action: "message", agent: "worker", message: "count the files", instructions: "be brief", tier: "quick", profile: "general" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "waiting is over" };
	}, inRex);
	try {
		const events = await pi.run("go");
		const results = toolResults(events, "subagent");
		assert.match(results[0].text, /Started subagent 'worker' in its own tab/);
		assert.equal(results[0].details.thinking, "low");
		assert.match(results[1].text, /A subagent's result arrived/);
		assert.match(lastReply(events), /^FINAL \[chat #2 report from worker@.{4} to main\]\nOutcome: succeeded\nI was asked: \[chat #1 from main@.{4} to worker\]\ncount the files$/);
		assert.ok(seen.childTools.includes("chat"), "a child is a member of the chat");
		assert.ok(seen.childTools.includes("subagent"), "a child can start children of its own");
		assert.match(seen.childSystem, /<subagent_instructions>\nbe brief/);
	} finally {
		await pi.close();
	}
});

test("subagent: the profiles here load, and a reviewer gets no tool that edits", { skip: !hasRex }, async () => {
	const seen = { description: "", tools: [], system: "" };
	const pi = await startPi((request) => {
		if (isChild(request)) {
			seen.tools = request.tools;
			seen.system = request.system;
			return { text: "Outcome: succeeded\nholds up" };
		}
		seen.description ||= request.descriptions.subagent;
		const { last } = request;
		if (typed(last)) return { tool: "subagent", args: { action: "message", agent: "critic", message: "check it", profile: "reviewer" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	}, inRex);
	try {
		const [started] = toolResults(await pi.run("go"), "subagent");
		assert.equal(started.details.thinking, "high");
		for (const name of ["reviewer", "tester", "writer", "scout", "researcher", "debugger", "frontend", "backend", "general"]) assert.match(seen.description, new RegExp(`${name} \\(`));
		assert.match(seen.description, /Start them without being asked/);
		assert.match(seen.description, /phone layout\) with the Emil design skills\) \[pick a tier\]/);
		assert.doesNotMatch(seen.description, /before it is built\) \[pick a tier\]/);
		assert.deepEqual([...seen.tools].sort(), ["bash", "chat", "find", "grep", "ls", "read", "web_fetch", "web_search"]);
		assert.match(seen.system, /prove it wrong/);
	} finally {
		await pi.close();
	}
});

test("subagent: a new child without a profile is refused and told which there are", { skip: !hasRex }, async () => {
	const pi = await startPi(({ last }) => (typed(last) ? { tool: "subagent", args: { action: "message", agent: "w", message: "go" } } : { text: "done" }), { ...inRex, files: { "agent/agents/odd.md": "---\ndescription: does: this\n---\nx" } });
	try {
		const warned = await pi.until((event) => event.type === "extension_ui_request" && event.method === "notify" && /left out/.test(event.message), { what: "the warning" });
		assert.match(warned.message, /odd\.md/);
		const [result] = toolResults(await pi.run("go"), "subagent");
		assert.equal(result.isError, true);
		assert.match(result.text, /needs a profile.*frontend \(.*general \(/);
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
