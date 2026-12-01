import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hasRex, startPi, toolResults } from "./harness.mjs";

/** A model that makes the chat calls it is given, one per prompt, in order. */
const scripted = (calls) => {
	let at = 0;
	return (request) => (request.last.role === "user" ? { tool: "chat", args: calls[at++] } : { text: "done" });
};

/** Run each call as its own prompt; return the tool results. */
async function each(pi, count) {
	const results = [];
	for (let i = 0; i < count; i++) results.push(toolResults(await pi.run(`step ${i}`), "chat")[0]);
	return results;
}

test("chat: plan, claim in order of needs, complete, and what becomes ready", async () => {
	const calls = [
		{ action: "plan", tasks: [{ key: "a", title: "parse" }, { key: "b", title: "print", needs: ["a"] }] },
		{ action: "claim", id: 2 },
		{ action: "claim" },
		{ action: "complete", id: 1, text: "parser written" },
		{ action: "read", state: "all" },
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
		const [file] = readdirSync(join(pi.agentDir, "chats"));
		assert.match(file, /^--.*project--\.jsonl$/);
		const kinds = readFileSync(join(pi.agentDir, "chats", file), "utf8").trim().split("\n").map((line) => JSON.parse(line).type);
		assert.deepEqual(kinds, ["task", "task", "claim", "settle"]);
	} finally {
		await pi.close();
	}
});

test("chat: a block offers options, only the author decides, three failures end reopening, and messages take replies", async () => {
	const calls = [
		{ action: "create", title: "pick a parser" },
		{ action: "claim", id: 1 },
		{ action: "block", id: 1, text: "Which library?", options: ["nom", "pest"] },
		{ action: "unblock", id: 1, text: "maybe" },
		{ action: "unblock", id: 1, text: "pe" },
		{ action: "read", id: 1 },
		...[1, 2, 3].flatMap(() => [{ action: "claim", id: 1 }, { action: "fail", id: 1, text: "no luck" }, { action: "reopen", id: 1 }]),
		{ action: "say", text: "hello all" },
		{ action: "say", id: 2, text: "seen" },
		{ action: "read" },
		{ action: "read", id: 2 },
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
		assert.equal(results[15].text, "Said #2. Nobody is told: tag who must see it now (@name or @everyone).");
		assert.match(results[17].text, /^\(1 finished tasks hidden; state "all" shows them\)\n#2 main@.{4}: hello all · 1 replies$/);
		assert.match(results[18].text, /^#2 message by main@.{4}\n\nhello all\n\nmain@.{4}: seen$/);
	} finally {
		await pi.close();
	}
});

test("chat: a subagent shares the chat under its own name, and only what it tags is told to main", { skip: !hasRex }, async () => {
	const pi = await startPi(
		(request) => {
			const { last } = request;
			if (request.system.includes("<subagent_role>")) {
				if (last.role === "user") return { tool: "chat", args: { action: "claim" } };
				if (last.text.startsWith("Claimed #1")) return { tool: "chat", args: { action: "say", text: "a note nobody needs now" } };
				if (last.text.startsWith("Said #3.")) return { tool: "chat", args: { action: "say", text: "@everyone which colour?" } };
				return { text: `Outcome: succeeded\n${last.text}` };
			}
			if (last.text.includes("report from helper")) return { tool: "chat", args: { action: "read" } };
			if (last.text.startsWith("Added task")) return { tool: "subagent", args: { action: "message", agent: "helper", message: "take your task" } };
			if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
			if (last.role === "user") return { tool: "chat", args: { action: "create", title: "for the helper", to: ["helper"] } };
			return { text: "done" };
		},
		{ rex: true },
	);
	try {
		const events = await pi.run("go");
		assert.match(toolResults(events, "chat").at(-1).text, /^#1 \[claimed by helper@.{4}\] for the helper · to helper$/m);
		const delivered = events.filter((event) => event.type === "message_end" && event.message?.customType === "chat").map((event) => event.message.content);
		assert.ok(delivered.some((text) => /^\[chat #4 from helper@.{4} to everyone\]\n@everyone which colour\?$/.test(text)), `the tagged question did not arrive; got ${JSON.stringify(delivered)}`);
		assert.ok(delivered.some((text) => /^\[chat #5 report from helper@.{4} to main\]\nOutcome: succeeded\nSaid #4, telling everyone\.$/.test(text)), `the report did not arrive; got ${JSON.stringify(delivered)}`);
		assert.ok(!delivered.some((text) => text.includes("a note nobody needs now")), `a message without a tag was told to main; got ${JSON.stringify(delivered)}`);
		assert.match(toolResults(events, "chat").at(-1).text, /^#3 helper@.{4}: a note nobody needs now$/m);
	} finally {
		await pi.close();
	}
});

test("chat: a direct message is one thread between its members, and others neither find it nor write in it", { skip: !hasRex }, async () => {
	const seen = { listing: "", refused: "" };
	let step = 0;
	const pi = await startPi(
		(request) => {
			const { last } = request;
			if (request.system.includes('You are the subagent "a"')) {
				if (last.text.includes("dm from main")) return { tool: "chat", args: { action: "dm", to: ["main"], text: "got it" } };
				return { text: last.role === "user" ? "Outcome: succeeded\nready" : "Outcome: succeeded\nanswered" };
			}
			if (request.system.includes('You are the subagent "b"')) {
				if (last.role === "user") return { tool: "chat", args: { action: "read" } };
				if (!seen.listing) {
					seen.listing = last.text;
					return { tool: "chat", args: { action: "say", id: 3, text: "let me in" } };
				}
				seen.refused ||= last.text;
				return { text: "Outcome: succeeded" };
			}
			if (last.role === "user" && !last.text.includes("[chat")) {
				step++;
				if (step === 1) return { tool: "subagent", args: { action: "message", agent: "a", message: "wait for my direct message" } };
				if (step === 2) return { tool: "chat", args: { action: "dm", to: ["a"], text: "the secret plan" } };
				if (step === 3) return { tool: "subagent", args: { action: "message", agent: "b", message: "read the chat" } };
				return { tool: "chat", args: { action: "read", id: 3 } };
			}
			if (last.text.includes("Started subagent") || last.text.startsWith("Sent #3")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "done" };
		},
		{ rex: true },
	);
	try {
		await pi.run("one");
		const second = await pi.run("two");
		assert.equal(toolResults(second, "chat")[0].text, "Sent #3, a direct message to a.");
		const delivered = second.filter((event) => event.type === "message_end" && event.message?.customType === "chat").map((event) => event.message.content);
		assert.ok(delivered.some((text) => /^\[chat #3 dm from a@.{4}\]\ngot it$/.test(text)), `the answer did not arrive; got ${JSON.stringify(delivered)}`);
		await pi.run("three");
		assert.ok(seen.listing.includes("read the chat"), `b did not list the chat; got ${seen.listing}`);
		assert.ok(!seen.listing.includes("#3"), `b found the direct message; got ${seen.listing}`);
		assert.match(seen.refused, /Only its members \(main, a\) can write in #3/);
		assert.match(toolResults(await pi.run("four"), "chat")[0].text, /^#3 direct messages of main, a\n\nmain@.{4}: the secret plan\n\na@.{4}: got it$/);
	} finally {
		await pi.close();
	}
});
