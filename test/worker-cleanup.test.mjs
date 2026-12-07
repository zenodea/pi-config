// No live terminals: a child calls a fake shutdown, and any unexpected Rex command fails the test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import worker from "../extensions/subagent.ts";
import { chatFile, change, keep, readChat, readEvents, TOLD } from "../extensions/lib/chat.ts";

const delay = 30 * 60_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const block = "block:fake-worker";
function fixture(t, { tree = false, ephemeral = false, git } = {}) {
	const base = mkdtempSync(join(tmpdir(), "worker-cleanup-"));
	const env = { PI_CODING_AGENT_DIR: base, PI_SUBAGENT: "worker", PI_SUBAGENT_FILES: join(base, "launcher"), PI_CHAT_PARENT: "main", PI_CHAT_PROJECT: base, PI_CHAT_PROJECT_TITLE: "testing", REX_BLOCK: block };
	for (const [key, value] of Object.entries(env)) {
		const saved = process.env[key];
		process.env[key] = value;
		t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
	}
	t.after(() => rmSync(base, { recursive: true, force: true }));
	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 2 * delay });
	const file = chatFile(base, base);
	const session = join(base, "saved.jsonl");
	writeFileSync(session, "transcript");
	const events = new Map(), bus = new Map(), commands = new Map();
	const unexpected = [];
	const emit = (name, event = {}) => events.get(name)?.forEach((fn) => fn(event, ctx));
	const state = { shutdowns: 0, idle: true, pending: false, draft: "" };
	const pi = {
		on: (k, f) => events.set(k, [...(events.get(k) ?? []), f]),
		events: { on: (k, f) => bus.set(k, f), emit: () => {} },
		registerTool() {}, registerCommand: (k, v) => commands.set(k, v),
		exec: async (cmd, args) => {
			if (cmd === "git" && git) return git(args);
			if (cmd === "rex" && args.slice(0, 2).join(" ") === "block inspect") return { code: 0, stdout: "", stderr: "" };
			unexpected.push([cmd, args]); throw Error("Unexpected command");
		},
	};
	t.after(() => assert.deepEqual(unexpected, []));
	const ctx = {
		cwd: base, mode: "tui", isProjectTrusted: () => false, isIdle: () => state.idle,
		hasPendingMessages: () => state.pending, shutdown: () => state.shutdowns++,
		sessionManager: { getSessionId: () => "abcd", getSessionFile: () => ephemeral ? undefined : session },
		ui: { getEditorText: () => state.draft, onTerminalInput: (fn) => { state.key = fn; return () => {}; }, notify() {} },
	};
	const add = (event) => change(file, (chat, record, at) => { record({ by: "main@aaaa", at, ...event }); return chat.seq; });
	const worktree = tree ? { root: base, path: join(base, "tree"), cwd: join(base, "tree"), branch: "pi/worker" } : undefined;
	if (tree) mkdirSync(worktree.path);
	add({ type: "agent", name: "worker", block, harness: "pi", parent: "main", worktree });
	worker(pi);
	emit("session_start", { reason: "startup" });
	const send = () => add({ type: "message", id: readChat(file).nextId(), to: ["worker"], text: "do work" });
	const settle = (seq, aborted = false) => {
		if (seq) bus.get(TOLD)({ from: "main", work: true, seq });
		emit("before_agent_start");
		emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "Outcome: succeeded" }] } });
		emit("agent_settled", { aborted });
	};
	const tick = async (ms) => { t.mock.timers.tick(ms); await flush(); };
	return { base, file, session, state, ctx, emit, send, settle, add, tick, commands, worktree };
}

test("only a finished child exits after thirty minutes; its session, report and checkout survive", async (t) => {
	const f = fixture(t, { tree: true, git: (args) => ({ code: 0, stdout: args.includes("symbolic-ref") ? "pi/worker" : "", stderr: "" }) });
	f.settle(f.send());
	await f.tick(delay - 30_000);
	assert.equal(f.state.shutdowns, 0);
	await f.tick(30_000);
	assert.equal(f.state.shutdowns, 1);
	const events = readEvents(f.file, 0).events;
	assert.equal(events.at(-1).automatic, true);
	assert.equal(events.at(-1).sessionFile, f.session);
	assert.ok(events.some((event) => event.report));
	assert.ok(existsSync(f.worktree.path) && existsSync(f.session));
	// A delayed shutdown/keeper for this generation cannot retire a new tab under the same name.
	f.add({ type: "agent", name: "worker", block: "replacement" });
	f.emit("session_shutdown", { reason: "quit" });
	keep(f.file, [{ name: "worker", block }]);
	assert.equal(readChat(f.file).agents.get("worker").gone, false);
});

for (const [why, interrupt] of Object.entries({
	"busy run": (f) => { f.state.idle = false; },
	"new direct run": (f) => f.emit("before_agent_start"),
	"pending local follow-up": (f) => { f.state.pending = true; },
	"undelivered message before prior run settled": (f) => { const from = f.send(); f.send(); f.settle(from); },
	"draft": (f) => { f.state.draft = "unsent"; },
	"waiting dialog": (f) => f.emit("ui_prompt_start"),
	"user shell command": (f) => f.emit("user_bash"),
	"stopped": (f) => f.add({ type: "stop", name: "worker" }),
	"aborted": (f) => f.settle(f.send(), true),
	"active descendant": (f) => { f.add({ type: "agent", name: "child", parent: "worker" }); f.add({ type: "agent", name: "grandchild", parent: "child" }); f.add({ type: "gone", name: "child" }); },
	"open addressed task": (f) => { f.add({ type: "task", id: 25, to: ["worker"], tell: [] }); },
	"open authored task": (f) => f.add({ type: "task", id: 25, by: "worker@abcd" }),
	"expired claim or blocked work": (f) => { f.add({ type: "task", id: 25 }); f.add({ type: "claim", task: 25, epoch: 1, by: "worker@abcd", until: 1 }); f.add({ type: "settle", task: 25, state: "blocked", epoch: 1, by: "worker@abcd" }); },
	"name reused": (f) => f.add({ type: "agent", name: "worker", block: "other" }),
	"transcript missing": (f) => rmSync(f.session),
})) {
	test(`automatic cleanup skips ${why}`, async (t) => {
		const f = fixture(t);
		f.settle(f.send());
		interrupt(f);
		await f.tick(delay + 30_000);
		assert.equal(f.state.shutdowns, 0);
	});
}

test("old ephemeral Pi workers are not silently discarded", async (t) => {
	const f = fixture(t, { ephemeral: true }); f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
});

for (const [why, git] of Object.entries({
	dirty: (args) => ({ code: 0, stdout: args.includes("status") ? "?? unsaved.txt" : "pi/worker", stderr: "" }),
	unmerged: (args) => ({ code: args.includes("merge-base") ? 1 : 0, stdout: args.includes("symbolic-ref") ? "pi/worker" : "", stderr: "" }),
	unknown: () => { throw Error("git unavailable"); },
})) {
	test(`automatic cleanup keeps checkout: ${why}`, async (t) => {
		const f = fixture(t, { tree: true, git }); f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	});
}

test("a real unmerged checkout stays open until clean and merged, without deleting it", async (t) => {
	const git = (args) => spawnSync("git", args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
	const f = fixture(t, { tree: true, git: (args) => { const res = git(args); return { code: res.status, stdout: res.stdout, stderr: res.stderr }; } });
	const run = (dir, ...args) => { const res = git(["-C", dir, ...args]); assert.equal(res.status, 0, res.stderr); };
	run(f.base, "init", "-b", "main");
	run(f.base, "config", "user.name", "Worker Test"); run(f.base, "config", "user.email", "test@localhost");
	run(f.base, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "base");
	run(f.base, "worktree", "add", "-b", "pi/worker", f.worktree.path);
	run(f.worktree.path, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "worker result");
	f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	run(f.base, "merge", "--ff-only", "pi/worker");
	writeFileSync(join(f.worktree.path, "draft"), "uncommitted");
	await f.tick(30_000); assert.equal(f.state.shutdowns, 0);
	rmSync(join(f.worktree.path, "draft"));
	await f.tick(30_000); assert.equal(f.state.shutdowns, 1);
	run(f.worktree.path, "rev-parse", "--verify", "refs/heads/pi/worker");
});

test("a pin landing during git inspection wins; /agents can unpin and give a fresh grace period", async (t) => {
	let checked = false;
	const f = fixture(t, { tree: true, git: async (args) => {
		if (!checked) {
			checked = true;
			f.ctx.ui.select = async (_title, options) => options.includes("Keep open") ? "Keep open" : options[0];
			await f.commands.get("agents").handler("", f.ctx);
		}
		return { code: 0, stdout: args.includes("symbolic-ref") ? "pi/worker" : "", stderr: "" };
	} });
	f.settle(f.send()); await f.tick(delay);
	assert.equal(checked, true);
	assert.equal(f.state.shutdowns, 0);
	assert.equal(readChat(f.file).agents.get("worker").keepOpen, true);
	f.ctx.ui.select = async (_title, options) => options.includes("Allow automatic cleanup") ? "Allow automatic cleanup" : options[0];
	await f.commands.get("agents").handler("", f.ctx);
	await f.tick(30_000);
	assert.equal(f.state.shutdowns, 0);
	await f.tick(delay); assert.equal(f.state.shutdowns, 1);
});
