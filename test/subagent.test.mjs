// Each child is a real Pi process. No terminal or Rex session is available.

import assert from "node:assert/strict";
import { test } from "node:test";
import { lastReply, startPi, toolResults } from "./harness.mjs";

const isChild = (request) => request.system.includes("<subagent_role>");
/** A prompt I typed, as opposed to what arrived through the chat. */
const typed = (last) => last.role === "user" && !last.text.includes("[chat");

test("subagent: a child runs without Rex and reports back through chat", async () => {
	const seen = { childTools: [], childSystem: "" };
	const pi = await startPi((request) => {
		if (isChild(request)) {
			seen.childTools = request.tools;
			seen.childSystem = request.system;
			return { text: `Outcome: succeeded\nI was asked: ${request.last.text}` };
		}
		const { last } = request;
		if (last.text.includes("report from worker")) return { text: `FINAL ${last.text}` };
		if (typed(last)) return { tool: "subagent", args: { agent: "worker", message: "count the files", instructions: "be brief", tier: "quick", profile: "general" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "waiting is over" };
	});
	try {
		const events = await pi.run("go");
		const results = toolResults(events, "subagent");
		assert.match(results[0].text, /Started subagent 'worker' in the background/);
		assert.equal(results[0].details.thinking, "low");
		assert.match(results[1].text, /A subagent's result arrived/);
		assert.match(lastReply(events), /^FINAL \[chat #2 report from worker@.{4} to main\]\nOutcome: succeeded\nI was asked: \[chat #1 from main@.{4} to worker\]\ncount the files$/);
		assert.ok(seen.childTools.includes("chat"), "a child is a member of the chat");
		assert.ok(!seen.childTools.includes("subagent"), "the bundled general profile leaves delegation to the lead");
		assert.match(seen.childSystem, /<subagent_instructions>\nbe brief/);
		assert.match(seen.childSystem, /Unless the user asks otherwise, own the whole assignment/);
		assert.match(seen.childSystem, /Result \(.*Checks \(.*Open \(/);
	} finally {
		await pi.close();
	}
});

test("subagent: a long-named worker can keep working past a legacy turn limit and return observed checks on a task", async () => {
	const name = "worker-" + "w".repeat(64);
	const task = [
		{ tool: "chat", args: { action: "claim", id: 1 } },
		{ tool: "bash", args: { command: "node --test missing.test.mjs" } },
		{ tool: "bash", args: { command: "node --test ok.test.mjs" } },
		{ tool: "chat", args: { action: "complete", id: 1, outcome: "succeeded", text: "Result: checked\nChecks: second run ok\nOpen: none\nPreview: n/a" } },
	];
	const pi = await startPi(request => {
		if (isChild(request)) return task.shift() ?? { text: "done" };
		const { last } = request;
		if (typed(last)) return { tool: "chat", args: { action: "create", title: "demo", to: [name] } };
		if (last.text.includes("Added task")) return { tool: "subagent", args: { action: "message", task: 1, agent: name, profile: "legacy", tier: "quick" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		if (last.text.includes("completed by")) return { tool: "chat", args: { action: "read", id: 1 } };
		return { text: "done" };
	}, { files: { "agent/guard.json": '{"yolo":true}', "agent/agents/legacy.md": "---\ndescription: test\nmax_turns: 1\n---\nCheck the task.", "ok.test.mjs": "" } });
	try {
		const events = await pi.run("start");
		assert.ok(!events.some(e => e.method === "select" && e.options.includes("Allow")), "ordinary worker commands inherit Pi's saved yolo mode");
		const read = toolResults(events, "chat").find(r => r.details?.observed);
		assert.ok(read, JSON.stringify(toolResults(events, "chat")));
		assert.equal(read.details.outcome, "succeeded");
		assert.equal(read.details.preview, "n/a");
		assert.deepEqual(read.details.observed.checks, [{ command: "node --test", exitCode: 1 }, { command: "node --test", exitCode: 0 }]);
		assert.match(read.text, /Observed this run: node --test: exit 1; node --test: exit 0/);
	} finally { await pi.close(); }
});

test("subagent: launch and recovery details are available on demand", async t => {
	const pi = await startPi(({ last }) => typed(last) ? { tool: "subagent", args: { action: "help" } } : { text: "ok" });
	t.after(() => pi.close());
	const [help] = toolResults(await pi.run("show help"), "subagent");
	assert.match(help.text, /quick .*standard .*deep .*ultra /);
	assert.match(help.text, /model and effort override profile defaults/);
	assert.match(help.text, /worktree new/);
	assert.match(help.text, /\/agents continue/);
});

test("subagent: a retired browser group never activates matching tools or defaults", async t => {
	const seen = [];
	const pi = await startPi(({ system, tools, last }) => {
		if (isChild({ system })) {
			seen.push([...tools].sort());
			return { text: "Outcome: succeeded" };
		}
		if (typed(last)) return { tool: "subagent", args: { agent: last.text, profile: last.text, message: "check" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "ok" };
	}, { files: {
		"agent/extensions/stub.ts": `export default function(pi) {
			pi.registerTool({ name: "browser_stub", defaultActive: false, label: "Stub", description: "test", parameters: { type: "object", properties: {} }, execute() { throw Error("unused"); } });
		}`,
		"agent/agents/mixed.md": "---\ntools: read, chat, browser_*\n---\nCheck.",
		"agent/agents/only.md": "---\ntools: [browser_*]\n---\nCheck.",
	} });
	t.after(() => pi.close());
	await pi.run("mixed");
	await pi.run("only");
	assert.deepEqual(seen, [["chat", "read"], []]);
});

test("subagent: the profiles here load, and a reviewer gets no tool that edits", async () => {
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
	});
	try {
		const [started] = toolResults(await pi.run("go"), "subagent");
		assert.equal(started.details.thinking, "high");
		for (const name of ["reviewer", "tester", "writer", "scout", "researcher", "debugger", "frontend", "backend", "general"]) assert.match(seen.description, new RegExp(`${name} \\(`));
		assert.match(seen.description, /at least two independent parts to hand out.*or a risky change needs a fresh review/);
		assert.match(seen.description, /Delegate whole problems/);
		assert.match(seen.description, /verify the combined result/);
		assert.match(seen.description, /phone layout\) with the Emil design skills\) \[default standard\]/);
		assert.doesNotMatch(seen.description, /reviewer \([^)]+\) \[default standard\]/);
		assert.deepEqual([...seen.tools].sort(), ["ast", "bash", "chat", "find", "ls", "read", "web_fetch", "web_search"]);
		assert.match(seen.system, /prove it wrong/);
	} finally {
		await pi.close();
	}
});

test("subagent: a profile's skills are the only ones its child sees, and a missing one is named", async () => {
	const skill = (name, more = "") => ({ [`agent/skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: about ${name}\n${more}---\nx` });
	const asked = "disable-model-invocation: true\n";
	const seen = {};
	let told = "";
	const names = (system) => [...system.matchAll(/<name>(.*?)<\/name>/g)].map((match) => match[1]).filter((name) => /^(ui|db)-/.test(name)).sort();
	const pi = await startPi((request) => {
		if (isChild(request)) {
			told ||= /<profile_skills>[\s\S]*<\/profile_skills>/.exec(request.system)?.[0] ?? "";
			seen[/You are the subagent "(\w+)"/.exec(request.system)[1]] = names(request.system);
			return { text: "Outcome: succeeded" };
		}
		const { last } = request;
		if (typed(last)) return { tool: "subagent", args: { action: "message", agent: last.text, message: "go", profile: last.text } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	}, { files: { ...skill("ui-color"), ...skill("ui-type"), ...skill("db-index"), ...skill("ui-ask", asked), ...skill("ui-person", asked), "agent/agents/looks.md": "---\ndescription: d\nskills: ui-ask, ui-*, gone\n---\nx", "agent/agents/all.md": "---\ndescription: d\n---\nx", "agent/agents/bare.md": "---\ndescription: d\nskills: []\n---\nx" } });
	try {
		const [looks] = toolResults(await pi.run("looks"), "subagent");
		assert.match(looks.text, /without these skills of its profile, which were not found: gone\./);
		assert.ok(pi.events.some((event) => event.method === "notify" && /looks profile names skills.*: gone\./.test(event.message)));
		assert.match(told, /- ui-ask: about ui-ask\n/, "one that pi offers nobody, but the profile names");
		assert.doesNotMatch(told, /ui-person|ui-color/);
		await pi.run("all");
		await pi.run("bare");
		assert.deepEqual(seen, { looks: ["ui-color", "ui-type"], all: ["db-index", "ui-color", "ui-type"], bare: [] });
	} finally {
		await pi.close();
	}
});
