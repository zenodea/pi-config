import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { lastReply, startPi, toolResults } from "./harness.mjs";

const isChild = (request) => request.system.includes("<subagent_role>");

test("subagent: a child runs in its own process and its report comes back as a message", async () => {
	const seen = { childTools: [], childSystem: "" };
	const pi = await startPi((request) => {
		if (isChild(request)) {
			seen.childTools = request.tools;
			seen.childSystem = request.system;
			return { text: `Outcome: succeeded\nI was asked: ${request.last.text}` };
		}
		const { last } = request;
		if (last.text.includes("[report from subagent")) return { text: `FINAL ${last.text}` };
		if (last.role === "user") return { tool: "subagent", args: { action: "message", agent: "worker", message: "count the files", instructions: "be brief", tier: "quick" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "waiting is over" };
	});
	try {
		const events = await pi.run("go");
		const results = toolResults(events, "subagent");
		assert.match(results[0].text, /Started subagent 'worker'/);
		assert.equal(results[0].details.thinking, "low");
		assert.match(results[1].text, /A subagent report arrived/);
		assert.match(lastReply(events), /FINAL \[report from subagent "worker"\]\nOutcome: succeeded\nI was asked: count the files/);
		assert.ok(!seen.childTools.includes("subagent"), "a child must not get the subagent tool");
		assert.match(seen.childSystem, /<subagent_instructions>\nbe brief/);
	} finally {
		await pi.close();
	}
});

test("subagent: status, a second message, and close", async () => {
	let step = 0;
	const pi = await startPi((request) => {
		if (isChild(request)) return { text: `Outcome: succeeded\n${request.last.text}` };
		const { last } = request;
		if (last.role === "user" && !last.text.includes("[report")) {
			step++;
			if (step === 1) return { tool: "subagent", args: { action: "message", agent: "a", message: "first" } };
			if (step === 2) return { tool: "subagent", args: { action: "message", agent: "a", message: "second" } };
			if (step === 3) return { tool: "subagent", args: { action: "status" } };
			if (step === 4) return { tool: "subagent", args: { action: "close", agent: "a" } };
			return { tool: "subagent", args: { action: "status" } };
		}
		if (last.text.includes("Started subagent") || last.text.includes("Sent a message")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	});
	try {
		await pi.run("one");
		const second = await pi.run("two");
		assert.match(toolResults(second, "subagent")[0].text, /Sent a message to subagent 'a'/);
		assert.ok(second.some((event) => event.type === "message_end" && JSON.stringify(event.message).includes("Outcome: succeeded\\nsecond")));
		assert.match(toolResults(await pi.run("three"), "subagent")[0].text, /^a: idle — first \[fake\/fake-model\]$/);
		assert.match(toolResults(await pi.run("four"), "subagent")[0].text, /Closed subagent 'a'/);
		assert.equal(toolResults(await pi.run("five"), "subagent")[0].text, "You have no subagents.");
	} finally {
		await pi.close();
	}
});

test("subagent: worktree new gives the child its own checkout and branch", async () => {
	const seen = { cwd: "" };
	let step = 0;
	const pi = await startPi((request) => {
		if (isChild(request)) {
			seen.cwd = /Current working directory: (.*)/.exec(request.system)?.[1] ?? request.system;
			return { text: "Outcome: succeeded" };
		}
		const { last } = request;
		if (last.role === "user" && !last.text.includes("[report")) {
			step++;
			if (step === 1) return { tool: "subagent", args: { action: "message", agent: "parser", message: "edit", worktree: "new" } };
			return { tool: "subagent", args: { action: "close", agent: "parser" } };
		}
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	});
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

test("subagent: a profile sets the child's tools and adds its prompt", async () => {
	const seen = { tools: [], system: "" };
	const pi = await startPi(
		(request) => {
			if (isChild(request)) {
				seen.tools = request.tools;
				seen.system = request.system;
				return { text: "Outcome: succeeded" };
			}
			const { last } = request;
			if (last.role === "user" && !last.text.includes("[report")) return { tool: "subagent", args: { action: "message", agent: "r", message: "look", profile: "reader" } };
			if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "done" };
		},
		{ files: { "agent/agents/reader.md": "---\ndescription: reads only\ntools: read, ls\n---\nYou only read files.\n" } },
	);
	try {
		await pi.run("go");
		assert.deepEqual([...seen.tools].sort(), ["ls", "read"]);
		assert.match(seen.system, /You only read files\./);
	} finally {
		await pi.close();
	}
});
