// The attempts here are real children in a Rex session of the test's own, each in a real worktree.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { hasRex, lastReply, startPi, toolResults } from "./harness.mjs";

const git = (cwd, ...args) => {
	const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
};
const told = (pi, pattern) => pi.until((event) => event.type === "extension_ui_request" && event.method === "notify" && pattern.test(event.message), { what: String(pattern) });

test("best-of: every attempt gets its own worktree, and the user is asked before anything is merged", { skip: !hasRex }, async () => {
	let asked = "";
	const pi = await startPi(({ system, messages, last }) => {
		if (system.includes("<subagent_role>")) return { text: "Outcome: succeeded" };
		asked ||= messages.find((message) => message.text.includes("/best-of"))?.text ?? "";
		const names = /yourself: (.+?)\. Use exactly/.exec(asked)?.[1]?.split(", ") ?? [];
		const started = messages.filter((message) => message.text.includes("Started subagent")).length;
		if (started < names.length && last.role !== "assistant") return { tool: "subagent", args: { action: "message", agent: names[started], message: "the spec", profile: "general", tier: "quick", worktree: "new" } };
		return { text: "Which one should I keep?" };
	}, { rex: true });
	try {
		git(pi.cwd, "init", "-q");
		git(pi.cwd, "commit", "-q", "--allow-empty", "-m", "start");
		const events = await pi.run("/best-of 2 tidy the page");
		assert.match(asked, /they want 2 separate attempts/);
		assert.match(asked, /Task: tidy the page\n/);
		const results = toolResults(events, "subagent");
		assert.equal(results.length, 2);
		for (const [i, result] of results.entries()) assert.match(result.text, new RegExp(`Started subagent 'try-[0-9a-f]{4}-${i + 1}'.*It works in .* on branch pi/`));
		assert.equal(git(pi.cwd, "worktree", "list").split("\n").length, 3);
		assert.match(lastReply(events), /Which one/);
	} finally {
		await pi.close();
		rmSync(`${pi.cwd}-wt`, { recursive: true, force: true });
	}
});

test("best-of: without a task, a fair number or a repository it says what is missing", { skip: !hasRex }, async () => {
	const pi = await startPi(() => ({ text: "should not run" }), { rex: true });
	try {
		const say = (message) => pi.request({ type: "prompt", message });
		await say("/best-of");
		await told(pi, /for example/);
		await say("/best-of 3");
		await say("/best-of 1 tidy");
		await told(pi, /takes 2 to 8/);
		await say("/best-of tidy");
		await told(pi, /needs a git repository/);
		assert.ok(!pi.events.some((event) => event.type === "agent_start"));
	} finally {
		await pi.close();
	}
});
