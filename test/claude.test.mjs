// A real Claude Code child. It runs on my Claude login and spends real tokens, so it only
// runs when asked for:
//
//   PI_TEST_CLAUDE=1 node --test test/claude.test.mjs
//
// It needs the claude and rex commands, and Claude Code must already trust this repo's
// folder: until a folder is trusted, Claude Code runs no hooks in it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hasRex, repo, startPi, toolResults } from "./harness.mjs";

const typed = (last) => last.role === "user" && !last.text.includes("[chat");

test("subagent: a Claude Code child hears its task, uses the chat, reports, and is woken while idle", { skip: !process.env.PI_TEST_CLAUDE || !hasRex, timeout: 240_000 }, async () => {
	let step = 0;
	const pi = await startPi(
		(request) => {
			const { last } = request;
			if (typed(last)) {
				step++;
				if (step === 1) {
					const message = 'Run the pi-chat command once to say exactly "@main ready" in the chat. Then end with a final answer of exactly one line: Outcome: succeeded';
					return { tool: "subagent", args: { action: "message", agent: "claw", harness: "claude", model: "haiku", message } };
				}
				if (step === 2) return { tool: "subagent", args: { action: "message", agent: "claw", message: "Answer with exactly two lines. Line one: Outcome: succeeded. Line two: pong" } };
				if (step === 3) return { tool: "subagent", args: { action: "message", agent: "claw", message: "Run the shell command `sleep 120`, then answer: Outcome: succeeded" } };
				if (step === 4) return { tool: "subagent", args: { action: "stop", agent: "claw" } };
				return { tool: "subagent", args: { action: "close", agent: "claw" } };
			}
			if (last.text.includes("Stopped subagent")) return { tool: "subagent", args: { action: "status" } };
			if (step === 3) return { text: "left it running" };
			if (last.text.includes("Started subagent") || last.text.includes("Sent a message")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "done" };
		},
		{ rex: true, cwd: repo },
	);
	const told = (events) => events.filter((event) => event.type === "message_end" && event.message?.customType === "chat").map((event) => event.message.content);
	try {
		const first = told(await pi.run("one"));
		assert.ok(first.some((text) => /^\[chat #2 from claw@.{4} to main\]\n@main ready$/.test(text)), `what the child said did not arrive; got ${JSON.stringify(first)}`);
		assert.ok(first.some((text) => /^\[chat #3 report from claw@.{4} to main\]\nOutcome: succeeded/.test(text)), `its report did not arrive; got ${JSON.stringify(first)}`);
		// The child is idle now, and has been for a while. A message in the chat wakes it, with nobody typing into its tab.
		await new Promise((resolve) => setTimeout(resolve, 8000));
		const second = told(await pi.run("two"));
		assert.ok(second.some((text) => /report from claw@.{4} to main\]\nOutcome: succeeded\.?\npong/.test(text)), `the idle child did not answer; got ${JSON.stringify(second)}`);
		// Stop ends a run that would take two minutes: the child is idle again and has reported nothing.
		await pi.run("three");
		await new Promise((resolve) => setTimeout(resolve, 8000));
		const stopped = toolResults(await pi.run("four"), "subagent");
		assert.match(stopped[0].text, /Stopped subagent 'claw'/);
		assert.match(stopped[1].text, /^claw: idle/);
		await new Promise((resolve) => setTimeout(resolve, 3000));
		assert.match(toolResults(await pi.run("five"), "subagent")[0].text, /Closed subagent 'claw'/);
		assert.ok(!pi.events.some((event) => event.type === "message_end" && event.message?.customType === "chat" && /report from claw/.test(event.message.content) && !/pong|Outcome: succeeded$/.test(event.message.content)), "the stopped run reported");
	} finally {
		await pi.close();
	}
});
