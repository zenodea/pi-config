// pi-chat, the chat for an agent that is not pi, run the way a Claude Code child's launcher and hooks run it.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { change, readChat, say } from "../extensions/lib/chat.ts";
import { repo } from "./harness.mjs";

const cli = join(repo, "extensions", "lib", "chat-cli.ts");
const main = { id: "main@aaaa", name: "main" };

function room() {
	const dir = mkdtempSync(join(tmpdir(), "pi-chat-cli-"));
	const file = join(dir, "chat.jsonl");
	const env = { ...process.env, PI_CHAT_FILE: file, PI_CHAT_ID: "claw@cccc", PI_CHAT_PARENT: "main", PI_CHAT_STATE: join(dir, "state"), PI_CHAT_FROM: "0" };
	const run = (args, input = "") => spawnSync(process.execPath, [cli, ...args], { env, input, encoding: "utf8" });
	return { dir, file, env, run, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("pi-chat: an agent that is not pi says, messages directly, and works a task", () => {
	const { file, run, close } = room();
	try {
		assert.equal(run(["say", "@main", "which", "colour?"]).stdout.trim(), "Said #1, telling main.");
		assert.equal(run(["dm", "main", "only for you"]).stdout.trim(), "Sent #2, a direct message to main.");
		assert.equal(run(["task", "write the parser", "--to", "claw"]).stdout.trim(), "Added task #3 write the parser");
		assert.match(run(["claim"]).stdout, /^Claimed #3 write the parser/);
		assert.equal(run(["complete", "3", "done", "and", "tested"]).stdout.trim(), "#3 is completed.");
		assert.match(run(["read", "--all"]).stdout, /^#3 \[completed\] write the parser · to claw\n#1 claw@cccc to main: @main which colour\?\n#2 dm claw, main: only for you$/m);
		const refused = run(["complete", "9"]);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /There is no #9 in the chat/);
		assert.equal(readChat(file).threads.find((thread) => thread.id === 1).by, "claw@cccc");
	} finally {
		close();
	}
});

test("pi-chat hooks: what I am told is given out once, and my final answer becomes my report", () => {
	const { file, run, close } = room();
	try {
		say(file, main, "write the tests", ["claw"]);
		say(file, main, "a note that tags nobody", []);
		// The prompt hook: plain text that the harness adds to the prompt.
		assert.match(run(["hook", "prompt"]).stdout, /^\[chat #1 from main@aaaa to claw\]\nwrite the tests$/);
		assert.equal(run(["hook", "prompt"]).stdout, "");
		// After a tool call: the same, in the form that hook takes.
		say(file, main, "@claw use the old key names", ["claw"]);
		const added = JSON.parse(run(["hook", "post-tool"]).stdout);
		assert.equal(added.hookSpecificOutput.hookEventName, "PostToolUse");
		assert.match(added.hookSpecificOutput.additionalContext, /^\[chat #3 from main@aaaa to claw\]\n@claw use the old key names$/);
		// At the end of a run: something new keeps it going; otherwise the answer is reported to the parent.
		say(file, main, "@claw one more thing", ["claw"]);
		const held = JSON.parse(run(["hook", "stop"], JSON.stringify({ last_assistant_message: "Outcome: succeeded" })).stdout);
		assert.equal(held.decision, "block");
		assert.match(held.reason, /one more thing/);
		assert.equal(run(["hook", "stop"], JSON.stringify({ last_assistant_message: "Outcome: succeeded\nall done" })).stdout, "");
		const report = readChat(file).threads.at(-1);
		assert.deepEqual([report.by, report.to, report.report, report.text], ["claw@cccc", ["main"], true, "Outcome: succeeded\nall done"]);
	} finally {
		close();
	}
});

test("pi-chat hook watch: waits while I am idle and ends with exit code 2 when something is for me", async () => {
	const { file, env, close } = room();
	try {
		change(file, (_chat, add, now) => add({ type: "agent", by: main.id, at: now, name: "claw", parent: "main", block: "b", harness: "claude" }));
		const watcher = spawn(process.execPath, [cli, "hook", "watch"], { env, stdio: ["ignore", "ignore", "pipe"] });
		let told = "";
		watcher.stderr.setEncoding("utf8").on("data", (chunk) => (told += chunk));
		const ended = new Promise((resolve) => watcher.on("close", resolve));
		await new Promise((resolve) => setTimeout(resolve, 1200));
		assert.equal(watcher.exitCode, null, "the watcher ended before there was anything to tell");
		say(file, main, "@claw wake up", ["claw"]);
		assert.equal(await ended, 2);
		assert.match(told, /^\[chat #1 from main@aaaa to claw\]\n@claw wake up$/);
		assert.equal(readFileSync(join(env.PI_CHAT_STATE, "cursor"), "utf8"), String(readFileSync(file).length));
	} finally {
		close();
	}
});
