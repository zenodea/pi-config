// The other programs a subagent can be. Their own command lines and hooks are written out here as
// Codex 0.167 and Antigravity 1.5 gave them; nothing here starts one or costs anything.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agyAnswer, agyInput, guestCommand, guestEffort } from "../extensions/lib/guest.ts";

const line = (event) => `${JSON.stringify(event)}\n`;
const message = (id, text) => line({ type: "message", id, by: "main@1234", at: 1, to: ["w"], text });

function child(t, harness, more = {}) {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pi-guest-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const files = join(base, "files");
	mkdirSync(files);
	const file = join(base, "chat.jsonl");
	const promptFile = join(files, "w.md");
	writeFileSync(promptFile, 'You are "w".\nBe brief.');
	writeFileSync(file, line({ type: "agent", by: "main@1234", at: 1, name: "w", parent: "main", block: "b1", harness, purpose: "p", model: harness, thinking: "", files }));
	const command = guestCommand({ harness, files, promptFile, chat: { file, id: "w@abcd", parent: "main", from: 0 }, cwd: base, trusted: true, ...more });
	const hook = (kind, input = {}) =>
		new Promise((resolve, reject) => {
			const proc = spawn(join(files, "pi-chat"), ["hook", kind], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, REX_BLOCK: "b1" } });
			let out = "";
			proc.stdout.on("data", (chunk) => (out += chunk));
			proc.on("close", (code) => (code ? reject(new Error(`hook ${kind}: ${code}`)) : resolve(out)));
			proc.stdin.end(JSON.stringify(input));
		});
	const events = () => readFileSync(file, "utf8").trim().split("\n").map((one) => JSON.parse(one));
	return { base, files, file, command, hook, events, busy: () => existsSync(join(files, "busy")) };
}

test("model and effort reach every program in its own words", (t) => {
	const set = { model: "m1", effort: "high" };
	const after = (args, flag) => args[args.indexOf(flag) + 1];
	for (const harness of ["claude", "agy"]) {
		const { command } = child(t, harness, set);
		assert.equal(after(command, "--model"), "m1");
		assert.equal(after(command, "--effort"), "high");
	}
	const { command } = child(t, "codex", set);
	assert.equal(after(command, "--model"), "m1");
	assert.ok(command.includes('model_reasoning_effort="high"'));
	for (const harness of ["claude", "codex", "agy"]) assert.doesNotMatch(child(t, harness).command.join(" "), /--model|--effort|reasoning_effort/, "left out, the program picks its own");
	assert.equal(guestEffort("minimal"), "low");
	assert.equal(guestEffort("xhigh"), "xhigh");
});

test("codex hooks are the same text for every child, so trusting them once is enough", (t) => {
	const hooks = (one) => one.command.filter((arg) => arg.startsWith("hooks."));
	const [a, b] = [child(t, "codex"), child(t, "codex")];
	assert.equal(hooks(a).length, 5);
	assert.deepEqual(hooks(a), hooks(b));
	assert.doesNotMatch(a.command.join(" "), /bypass/);
});

test("trust is passed on only for a project pi trusts", (t) => {
	for (const harness of ["codex", "agy"]) {
		const trusts = (one) => one.command.some((arg) => arg.includes("trusted") && arg.includes(`"${one.base}"`));
		assert.equal(trusts(child(t, harness)), true);
		assert.equal(trusts(child(t, harness, { trusted: false })), false);
	}
});

test("codex may write what a commit in its worktree writes, not git's hooks or config", (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-guest-git-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args) => execFileSync("git", ["-C", join(root, "main"), "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "pipe" });
	mkdirSync(join(root, "main"));
	git("init", "-q");
	git("commit", "-q", "--allow-empty", "-m", "a");
	git("worktree", "add", "-q", join(root, "w"));
	const { command, file, files } = child(t, "codex", { worktree: { path: join(root, "w"), root: join(root, "main") } });
	const roots = JSON.parse(command.find((arg) => arg.startsWith("sandbox_workspace_write.writable_roots=")).split("=")[1]);
	const dir = join(root, "main", ".git");
	assert.deepEqual(roots, [join(file, ".."), files, join(dir, "worktrees", "w"), join(dir, "objects"), join(dir, "refs"), join(dir, "logs")]);
});

test("codex: told with its prompt and after a tool call, reports when it stops, pauses when interrupted", async (t) => {
	const { file, files, hook, events, busy } = child(t, "codex");
	appendFileSync(file, message(1, "do it"));
	await hook("start", { session_id: "s1" });
	assert.equal(readFileSync(join(files, "session"), "utf8"), "s1");
	assert.match(await hook("prompt", { session_id: "s1", prompt: "x" }), /^\[chat #1 from main@1234 to w\]\ndo it$/);
	appendFileSync(file, message(2, "and this"));
	assert.equal(await hook("post-tool", { session_id: "sub" }), "", "a subagent of its own is not told what is for it");
	assert.match(JSON.parse(await hook("post-tool", { session_id: "s1" })).hookSpecificOutput.additionalContext, /and this/);
	appendFileSync(file, message(3, "one more"));
	const held = JSON.parse(await hook("stop", { session_id: "s1", last_assistant_message: "done" }));
	assert.equal(held.decision, "block");
	assert.match(held.reason, /one more/);
	assert.equal(busy(), true);
	assert.equal(await hook("stop", { session_id: "s1", last_assistant_message: "all done" }), "");
	assert.equal(busy(), false);
	const reported = events().at(-1);
	assert.deepEqual([reported.type, reported.report, reported.text, reported.to], ["message", true, "all done", ["main"]]);
	await hook("interrupt", { session_id: "s1" });
	assert.deepEqual([events().at(-1).type, events().at(-1).stopped], ["idle", true]);
});

test("antigravity: role prompt at the start, told before a model call, its report read from the transcript", async (t) => {
	const { base, file, hook, events, busy } = child(t, "agy");
	const me = { conversationId: "c1", rootConversationId: "c1" };
	const said = (out) => JSON.parse(out).injectSteps?.[0].systemMessage.systemMessage;
	assert.match(said(await hook("start", me)), /^You are "w"\./);
	assert.deepEqual(JSON.parse(await hook("invocation", me)), {}, "with nothing new it still answers JSON");
	appendFileSync(file, message(1, "do it"));
	assert.deepEqual(JSON.parse(await hook("invocation", { conversationId: "c2", rootConversationId: "c1" })), {});
	assert.match(said(await hook("invocation", me)), /do it/);
	const transcriptPath = join(base, "transcript.jsonl");
	const step = (source, type, content) => line({ source, type, status: "DONE", content });
	writeFileSync(transcriptPath, step("USER_EXPLICIT", "USER_INPUT", "x") + step("MODEL", "PLANNER_RESPONSE", "looking") + step("MODEL", "GENERIC", "tool output") + step("MODEL", "PLANNER_RESPONSE", "all done"));
	appendFileSync(file, message(2, "wait"));
	const held = JSON.parse(await hook("stop", { ...me, transcriptPath, terminationReason: "NO_TOOL_CALL" }));
	assert.equal(held.decision, "continue");
	assert.deepEqual(JSON.parse(await hook("stop", { ...me, transcriptPath, terminationReason: "NO_TOOL_CALL", error: "" })), {});
	assert.equal(busy(), false);
	assert.deepEqual([events().at(-1).report, events().at(-1).text], [true, "all done"]);
	assert.equal(agyAnswer(`${readFileSync(transcriptPath, "utf8")}${step("USER_EXPLICIT", "USER_INPUT", "y")}`), "", "an answer to an earlier prompt is not this one's");
});

test("antigravity is typed to only while its input line is empty", () => {
	const rule = "─".repeat(40);
	const screen = (before, input) => `${before}\n${rule}\n${input}\n${rule}\n? for shortcuts    auto`;
	assert.deepEqual(agyInput(screen("  WOKEN\n", ">")), { empty: true, interrupted: false });
	assert.deepEqual(agyInput(screen("", "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)")), { empty: true, interrupted: false });
	assert.equal(agyInput(screen("", "> my draft text")).empty, false);
	assert.equal(agyInput(screen("", "> my draft\n  goes on")).empty, false);
	assert.equal(agyInput(screen("● Ran (sleep 50)\n\n  ⎿  Interrupted · What should Antigravity CLI do instead?", ">")).interrupted, true);
	assert.equal(agyInput("a question with no input line"), undefined);
});
