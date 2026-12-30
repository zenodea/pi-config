// No live terminals: a child calls a fake shutdown, and any unexpected Rex command fails the test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import worker from "../extensions/subagent.ts";
import { chatFile, change, keep, readChat, readEvents, TOLD } from "../extensions/lib/chat.ts";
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
		sessionManager: { getSessionId: () => "abcd", getBranch: () => [], getSessionFile: () => ephemeral ? undefined : session },
		ui: { getEditorText: () => state.draft, onTerminalInput: (fn) => { state.key = fn; return () => {}; }, notify() {} },
	};
	const add = (event) => change(file, (chat, record, at) => { record({ by: "main@aaaa", at, ...event }); return chat.seq; });
	const worktree = tree ? { root: base, path: join(base, "tree"), cwd: join(base, "tree"), branch: "pi/worker" } : undefined;
	if (tree) mkdirSync(worktree.path);
	add({ type: "agent", name: "worker", block, harness: "pi", parent: "main", worktree });
	worker(pi);
	emit("session_start", { reason: "startup" });
	const send = () => add({ type: "message", id: readChat(file).nextId(), to: ["worker"], text: "do work" });
	const start = (seq, from = "main") => {
		bus.get(TOLD)({ from, seq, work: true });
		emit("before_agent_start", { messageType: "custom", message: { customType: "chat", details: { seq } }, systemPromptOptions: { skills: [] } });
	};
	const end = () => {
		emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "Outcome: succeeded" }] } });
		emit("agent_settled");
	};
	const settle = (seq) => { start(seq); end(); };
	const question = (by, on) => add({ ...(on ? { type: "reply", on } : { type: "message", id: readChat(file).nextId() }), by, to: ["worker"], text: "Which test?" });
	const answer = (on) => add({ type: "reply", on, by: "worker@abcd", text: "The cleanup test." });
	const tick = async (ms) => { t.mock.timers.tick(ms); await flush(); };
	const reload = (history) => {
		emit("session_shutdown", { reason: "reload" });
		events.clear(); bus.clear();
		ctx.sessionManager.getBranch = () => history;
		worker(pi);
		emit("session_start", { reason: "reload" });
	};
	return { base, file, session, state, ctx, emit, send, start, end, settle, question, answer, add, tick, commands, worktree, bus, reload };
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

test("a finished worker leaves the shared checkout and its edits alone", async (t) => {
	const f = fixture(t);
	mkdirSync(join(f.base, ".git"));
	const path = join(f.base, "parent.txt");
	writeFileSync(path, "unfinished");
	f.settle(f.send());
	writeFileSync(path, "another edit");
	await f.tick(delay);
	assert.equal(f.state.shutdowns, 1);
	assert.equal(readFileSync(path, "utf8"), "another edit");
	assert.ok(existsSync(f.session));
});

for (const from of ["you", "peer"]) {
	test(`answering ${from} in chat restarts the idle clock without requiring another parent report`, async (t) => {
		const f = fixture(t);
		f.settle(f.send());
		await f.tick(delay - 30_000);
		f.start(f.question(from), from);
		f.answer(3);
		f.end();
		await f.tick(delay - 30_000);
		assert.equal(f.state.shutdowns, 0);
		await f.tick(30_000);
		assert.equal(f.state.shutdowns, 1);
	});
}

test("a stopped DM survives reload; a failed retry answers the user, not the parent", async t => {
	const f = fixture(t);
	const seq = f.add({ type: "message", by: "you", id: 1, dm: true, to: ["worker"], text: "Are you there?" });
	const details = { seq, from: "you", userDM: 1, work: false };
	f.bus.get(TOLD)(details);
	f.emit("message_end", { message: { role: "assistant", content: [{ type: "text", text: "incomplete" }], stopReason: "aborted" } });
	f.emit("agent_settled", { aborted: true });
	f.reload([{ type: "custom_message", customType: "chat", details }, { type: "message", message: { role: "assistant", stopReason: "aborted" } }]);
	f.emit("message_end", { message: { role: "assistant", content: [], stopReason: "error", errorMessage: "no more tokens" } });
	f.emit("agent_before_settle", { outcome: "error" });
	await f.tick(0);
	f.emit("agent_settled");
	assert.deepEqual(readChat(f.file).threads.map(t => t.replies.map(r => r.text)), [["Failed: no more tokens"]]);
});

for (const answered of [false, true]) {
	test(`a question delivered after the previous report needs its own answer (answered: ${answered})`, async (t) => {
		const f = fixture(t);
		f.start(f.send());
		const seq = f.question("peer");
		f.end();
		f.start(seq, "peer");
		if (answered) f.answer(2);
		f.end();
		await f.tick(delay);
		assert.equal(f.state.shutdowns, answered ? 1 : 0);
	});
}

for (const [why, interrupt] of Object.entries({
	"busy run": (f) => { f.state.idle = false; },
	"Keep open": (f) => { f.add({ type: "pin", name: "worker", keepOpen: true }); },
	"an unanswered chat message": (f) => { f.start(f.question("you"), "you"); f.end(); },
	"an unanswered follow-up in an answered thread": (f) => {
		f.start(f.question("you"), "you"); f.answer(3); f.end();
		f.start(f.question("you", 3), "you"); f.end();
	},
	"a new parent assignment without a result": (f) => { f.start(f.send()); f.answer(3); f.emit("agent_settled"); },
	"undelivered message before prior run settled": (f) => { const from = f.send(); f.send(); f.settle(from); },
	"draft": (f) => { f.state.draft = "unsent"; },
	"active descendant": (f) => { f.add({ type: "agent", name: "child", parent: "worker" }); f.add({ type: "agent", name: "grandchild", parent: "child" }); f.add({ type: "gone", name: "child" }); },
	"open addressed task": (f) => { f.add({ type: "task", id: 25, to: ["worker"], tell: [] }); },
})) {
	test(`automatic cleanup skips ${why}`, async (t) => {
		const f = fixture(t);
		f.settle(f.send());
		interrupt(f);
		await f.tick(delay + 30_000);
		assert.equal(f.state.shutdowns, 0);
	});
}

for (const [why, git] of Object.entries({
	dirty: (args) => ({ code: 0, stdout: args.includes("status") ? "?? unsaved.txt" : "pi/worker", stderr: "" }),
	"switched branch": (args) => ({ code: 0, stdout: args.includes("symbolic-ref") ? "feature/other" : "", stderr: "" }),
	unknown: () => { throw Error("git unavailable"); },
})) {
	test(`automatic cleanup keeps checkout: ${why}`, async (t) => {
		const f = fixture(t, { tree: true, git }); f.settle(f.send()); await f.tick(delay); assert.equal(f.state.shutdowns, 0);
	});
}

test("unmerged commits survive auto-close; only the worker’s own uncommitted edits keep the tab open", async (t) => {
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
	writeFileSync(join(f.worktree.path, "result"), "worker result");
	run(f.worktree.path, "add", "result");
	run(f.worktree.path, "-c", "commit.gpgsign=false", "commit", "-m", "worker result");
	f.settle(f.send());
	writeFileSync(join(f.worktree.path, "draft"), "uncommitted");
	await f.tick(delay); assert.equal(f.state.shutdowns, 0);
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
	assert.equal(readFileSync(inherited, "utf8"), "parent edit");
	assert.equal(git(["-C", f.base, "show", "pi/worker:result"]).stdout, "worker result");
	assert.equal(git(["-C", f.base, "merge-base", "--is-ancestor", "pi/worker", "main"]).status, 1);
});
