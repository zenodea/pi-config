// No live terminals: a child calls a fake shutdown, and any unexpected Rex command fails the test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import worker from "../extensions/subagent.ts";
import { chatFile, change, keep, readChat, readEvents, TOLD } from "../extensions/lib/chat.ts";
import { CHECK_DRAFTS } from "../extensions/lib/draft-box.ts";
import { copyChanges } from "../extensions/lib/worktree.ts";

const delay = 5 * 60_000;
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
		events: { on: (k, f) => bus.set(k, f), emit: (k, data) => bus.get(k)?.(data) },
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
	const settle = (seq, aborted = false, work = true) => {
		if (seq) bus.get(TOLD)({ from: "main", work, seq });
		emit("before_agent_start");
		emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "Outcome: succeeded" }] } });
		emit("agent_settled", { aborted });
	};
	const tick = async (ms) => { t.mock.timers.tick(ms); await flush(); };
	const reload = (history) => {
		emit("session_shutdown", { reason: "reload" });
		events.clear(); bus.clear();
		ctx.sessionManager.getBranch = () => history;
		worker(pi);
		emit("session_start", { reason: "reload" });
	};
	return { base, file, session, state, ctx, emit, send, settle, add, tick, commands, worktree, bus, reload };
}

test("only a finished child exits after five idle minutes; its session, report and checkout survive", async (t) => {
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
	"unsent chat draft": (f) => f.bus.set(CHECK_DRAFTS, hold => hold()),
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

test("a quiet follow-up keeps the completed task but restarts the full five minutes", async (t) => {
	const f = fixture(t);
	const finished = () => { const chat = readChat(f.file); return chat.finished(chat.agents.get("worker"), Date.now()); };
	const task = f.add({ type: "task", id: 1, to: ["worker"] });
	f.bus.get(TOLD)({ from: "main", seq: task, work: false });
	f.emit("before_agent_start");
	f.add({ type: "settle", task: 1, state: "completed", by: "worker@abcd", text: "Done" });
	f.emit("agent_settled");
	assert.equal(finished(), true);
	await f.tick(delay - 30_000);
	const reply = f.add({ type: "reply", on: 1, to: ["worker"], text: "Which tests?" });
	assert.equal(finished(), false);
	f.add({ type: "reply", by: "worker@abcd", on: 1, to: ["main"], text: "All of them." });
	f.settle(reply, false, false);
	assert.equal(finished(), true);
	assert.ok(!readChat(f.file).threads.some(t => t.report));
	await f.tick(delay - 30_000); assert.equal(f.state.shutdowns, 0);
	await f.tick(30_000); assert.equal(f.state.shutdowns, 1);
});

test("/reload restarts the five minutes only for a worker that answered the latest delivery", async (t) => {
	const f = fixture(t);
	const seq = f.send();
	f.settle(seq);
	const answer = { type: "message", message: { role: "assistant", stopReason: "stop" } };
	const delivery = { type: "custom_message", customType: "chat", details: { seq } };
	f.reload([answer, delivery]);
	await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	f.reload([{ ...delivery, details: { seq: seq - 1 } }, answer]);
	await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	f.reload([delivery, answer]);
	await f.tick(delay - 30_000); assert.equal(f.state.shutdowns, 0);
	await f.tick(30_000); assert.equal(f.state.shutdowns, 1);
});

test("an old report never counts as completion for a new assignment", async (t) => {
	const f = fixture(t);
	f.settle(f.send());
	f.bus.get(TOLD)({ from: "main", seq: f.send(), work: true });
	f.emit("before_agent_start");
	f.emit("agent_settled");
	await f.tick(delay);
	assert.equal(f.state.shutdowns, 0);
});

test("/agents puts finished workers in their own group even when pinned", async (t) => {
	const f = fixture(t);
	f.settle(f.send());
	f.add({ type: "pin", name: "worker", keepOpen: true });
	f.add({ type: "agent", name: "busy", block: "another" });
	const menus = [];
	f.ctx.ui.select = async (title, rows) => { menus.push({ title, rows }); return rows.find(row => row === "Finished (1)"); };
	await f.commands.get("agents").handler("", f.ctx);
	assert.equal(menus.length, 2);
	assert.equal(menus[0].rows.length, 2);
	assert.match(menus[0].rows[0], /^busy · working/);
	assert.match(menus[1].title, /^Finished/);
	assert.match(menus[1].rows[0], /^worker · .*kept open/);
});

test("old ephemeral Pi workers are not silently discarded", async (t) => {
	const f = fixture(t, { ephemeral: true }); f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
});

for (const [why, git] of Object.entries({
	dirty: (args) => ({ code: 0, stdout: args.includes("status") ? "?? unsaved.txt" : "pi/worker", stderr: "" }),
	unmerged: (args) => ({ code: args.includes("merge-base") ? 1 : 0, stdout: args.includes("symbolic-ref") ? "pi/worker" : "", stderr: "" }),
	"switched branch": (args) => ({ code: 0, stdout: args.includes("symbolic-ref") ? "feature/other" : "", stderr: "" }),
	unknown: () => { throw Error("git unavailable"); },
})) {
	test(`automatic cleanup keeps checkout: ${why}`, async (t) => {
		const f = fixture(t, { tree: true, git }); f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	});
}

test("only unchanged inherited files are exempt, and only after a real merge", async (t) => {
	const git = (args) => spawnSync("git", args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
	const f = fixture(t, { tree: true, git: (args) => { const res = git(args); return { code: res.status, stdout: res.stdout, stderr: res.stderr }; } });
	const run = (dir, ...args) => { const res = git(["-C", dir, ...args]); assert.equal(res.status, 0, res.stderr); };
	run(f.base, "init", "-b", "main");
	run(f.base, "config", "user.name", "Worker Test"); run(f.base, "config", "user.email", "test@localhost");
	writeFileSync(join(f.base, "inherited"), "initial");
	run(f.base, "add", "inherited");
	run(f.base, "-c", "commit.gpgsign=false", "commit", "-m", "base");
	run(f.base, "worktree", "add", "-b", "pi/worker", f.worktree.path);
	writeFileSync(join(f.base, ".git/info/exclude"), "chats/\nsaved.jsonl\ntree/\n");
	writeFileSync(join(f.base, "inherited"), "parent edit");
	const copied = copyChanges(f.base, f.worktree.path);
	assert.deepEqual(Object.keys(copied), ["inherited"]);
	f.add({ type: "agent", name: "worker", block, worktree: { ...f.worktree, copied } });
	run(f.worktree.path, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "worker result");
	f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	run(f.base, "merge", "--ff-only", "pi/worker");
	writeFileSync(join(f.worktree.path, "draft"), "uncommitted");
	await f.tick(30_000); assert.equal(f.state.shutdowns, 0);
	rmSync(join(f.worktree.path, "draft"));
	const inherited = join(f.worktree.path, "inherited");
	writeFileSync(inherited, "worker edit");
	await f.tick(30_000); assert.equal(f.state.shutdowns, 0);
	run(f.worktree.path, "add", "inherited");
	writeFileSync(inherited, "parent edit"); // A matching file can still hide different staged content.
	await f.tick(30_000); assert.equal(f.state.shutdowns, 0);
	run(f.worktree.path, "restore", "--staged", "inherited");
	chmodSync(inherited, 0o755);
	await f.tick(30_000); assert.equal(f.state.shutdowns, 0);
	chmodSync(inherited, 0o644);
	await f.tick(30_000); assert.equal(f.state.shutdowns, 1);
	assert.ok(existsSync(inherited));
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
