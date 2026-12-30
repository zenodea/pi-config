// The attempts here are background Pi children, each in a real worktree.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { lastReply, startPi, toolResults } from "./harness.mjs";
import bestOf from "../extensions/best-of.ts";

test("best-of does not guess branch names if listing fails", async () => {
	let handler, warning;
	bestOf({ registerMessageRenderer() {}, registerCommand(_, command) { handler = command.handler; },
		exec: async (_, [op]) => ({ code: Number(op === "for-each-ref"), stdout: "" }),
		sendMessage() { assert.fail("must not start attempts"); } });
	await handler("build it", { ui: { notify: message => warning = message } });
	assert.match(warning, /Could not list local branches/);
});

const git = (cwd, ...args) => {
	const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
};

test("best-of: large requests use fresh names without listing every attempt", async () => {
	let asked;
	const pi = await startPi(({ last }) => { asked = last.text; return { text: "received" }; });
	try {
		git(pi.cwd, "init", "-q");
		git(pi.cwd, "commit", "-q", "--allow-empty", "-m", "start");
		await pi.run("/best-of 101 tidy the page");
		assert.match(asked, /101 separate attempts/);
		assert.match(asked, /(?<prefix>try-[a-z]+-)1 through \k<prefix>101\./);
	} finally {
		await pi.close();
	}
});

test("best-of: every attempt gets its own worktree, and the user is asked before anything is merged", async () => {
	let asked = "";
	const pi = await startPi(({ system, messages, last }) => {
		if (system.includes("<subagent_role>")) return { text: "Outcome: succeeded" };
		asked ||= messages.find((message) => message.text.includes("/best-of"))?.text ?? "";
		const names = /yourself: (.+?)\. Use exactly/.exec(asked)?.[1]?.split(", ") ?? [];
		const started = messages.filter((message) => message.text.includes("Started subagent")).length;
		if (started < names.length && last.role !== "assistant") return { tool: "subagent", args: { action: "message", agent: names[started], message: "the spec", profile: "general", tier: "quick", worktree: "new" } };
		return { text: "Which one should I keep?" };
	});
	try {
		git(pi.cwd, "init", "-q");
		git(pi.cwd, "commit", "-q", "--allow-empty", "-m", "start");
		const events = await pi.run("/best-of 2 tidy the page");
		assert.match(asked, /they want 2 separate attempts/);
		assert.match(asked, /Task: tidy the page\n/);
		assert.match(asked, /same acceptance check for everyone/);
		assert.match(asked, /each worker .*Result: .*Checks: .*Open: .*Preview: /);
		assert.match(asked, /automatic Observed line.*not proof/);
		assert.match(asked, /Merge nothing before they answer/);
		assert.match(asked, /verify the integrated result/);
		const results = toolResults(events, "subagent");
		assert.equal(results.length, 2);
		const names = results.map((result) => /Started subagent '(try-[a-z]+)'.*It works in .* on branch pi\//.exec(result.text)?.[1]);
		assert.ok(names.every(Boolean) && new Set(names).size === 2, String(names));
		assert.equal(git(pi.cwd, "worktree", "list").split("\n").length, 3);
		assert.match(lastReply(events), /Which one/);
	} finally {
		await pi.close();
		rmSync(`${pi.cwd}-wt`, { recursive: true, force: true });
	}
});
