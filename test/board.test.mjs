import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startPi, toolResults } from "./harness.mjs";

/** A model that makes the board calls it is given, one per prompt, in order. */
const scripted = (calls) => {
	let at = 0;
	return (request) => (request.last.role === "user" ? { tool: "board", args: calls[at++] } : { text: "done" });
};

/** Run each call as its own prompt; return the tool results. */
async function each(pi, count) {
	const results = [];
	for (let i = 0; i < count; i++) results.push(toolResults(await pi.run(`step ${i}`), "board")[0]);
	return results;
}

test("board: plan, claim in order of needs, complete, and what becomes ready", async () => {
	const calls = [
		{ action: "plan", tasks: [{ key: "a", title: "parse" }, { key: "b", title: "print", needs: ["a"] }] },
		{ action: "claim", id: 2 },
		{ action: "claim" },
		{ action: "complete", id: 1, text: "parser written" },
		{ action: "list", state: "all" },
		{ action: "read", id: 1 },
	];
	const pi = await startPi(scripted(calls));
	try {
		const [plan, early, claim, complete, list, read] = await each(pi, calls.length);
		assert.equal(plan.text, "Added 2 tasks:\n#1 a (ready) parse\n#2 b (waiting) print");
		assert.equal(early.isError, true);
		assert.match(early.text, /#2 is waiting, so it cannot be claimed/);
		assert.match(claim.text, /^Claimed #1 parse for 30 minutes/);
		assert.equal(complete.text, "#1 is completed. Now ready: #2.");
		assert.match(list.text, /^#2 \[ready\] print · needs #1\n#1 \[completed\] parse$/);
		assert.match(read.text, /^#1 parse\ncompleted · by main@.{4}\nResult: parser written$/);
		// One JSON line per change, in the project's own file.
		const [file] = readdirSync(join(pi.agentDir, "boards"));
		assert.match(file, /^--.*project--\.jsonl$/);
		const kinds = readFileSync(join(pi.agentDir, "boards", file), "utf8").trim().split("\n").map((line) => JSON.parse(line).type);
		assert.deepEqual(kinds, ["task", "task", "claim", "settle"]);
	} finally {
		await pi.close();
	}
});

test("board: a block offers options, only the author decides, three failures end reopening", async () => {
	const calls = [
		{ action: "create", title: "pick a parser" },
		{ action: "claim", id: 1 },
		{ action: "block", id: 1, text: "Which library?", options: ["nom", "pest"] },
		{ action: "unblock", id: 1, text: "maybe" },
		{ action: "unblock", id: 1, text: "pe" },
		{ action: "read", id: 1 },
		...[1, 2, 3].flatMap(() => [{ action: "claim", id: 1 }, { action: "fail", id: 1, text: "no luck" }, { action: "reopen", id: 1 }]),
		{ action: "post", title: "note to all", text: "hello" },
		{ action: "reply", id: 2, text: "seen" },
		{ action: "list" },
	];
	const pi = await startPi(scripted(calls));
	try {
		const results = await each(pi, calls.length);
		assert.match(results[2].text, /#1 is blocked\./);
		assert.match(results[3].text, /asks for a decision: put one of its options in text \(nom \/ pest\)/);
		assert.equal(results[4].text, "#1 is ready, decided: pest.");
		assert.match(results[5].text, /Decided: pest \(asked: Which library\?\)/);
		assert.equal(results[8].text, "#1 is ready.");
		assert.equal(results[11].text, "#1 is ready.");
		assert.match(results[14].text, /#1 has failed 3 times\. Rewrite it as a new task/);
		assert.match(results[17].text, /#2 \[note\] note to all · by main@.{4} · 1 replies\n\(1 finished tasks hidden/);
	} finally {
		await pi.close();
	}
});

test("board: a subagent shares the board and acts under its own name", async () => {
	const pi = await startPi((request) => {
		const { last } = request;
		if (request.system.includes("<subagent_role>")) {
			if (last.role === "user") return { tool: "board", args: { action: "claim" } };
			return { text: `Outcome: succeeded\n${last.text}` };
		}
		if (last.text.includes("[report from subagent")) return { tool: "board", args: { action: "list" } };
		if (last.role === "user") return { tool: "board", args: { action: "create", title: "for the helper", for: "helper" } };
		if (last.text.startsWith("Added task")) return { tool: "subagent", args: { action: "message", agent: "helper", message: "take your task" } };
		if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
		return { text: "done" };
	});
	try {
		const events = await pi.run("go");
		assert.match(toolResults(events, "board").at(-1).text, /^#1 \[claimed by helper@.{4}\] for the helper · for helper$/);
	} finally {
		await pi.close();
	}
});
