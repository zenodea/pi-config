// Exercise the parent keeper with the real chat log and a fake Rex. Never touch a user's tab.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { change, chatFile, readChat, readEvents, sizeOf } from "../extensions/lib/chat.ts";
import { due } from "../extensions/lib/worktree-clean.ts";
import worker from "../extensions/subagent.ts";

const grace = 300_000, period = 30_000;
const block = "block:worker";
const rule = "─".repeat(80);
const screen = [rule, "❯\u00a0", rule, "  claude-opus-5-5 • high │ $1.99 43.0%/1.0M │ repo", "  -- INSERT -- ⏵⏵ auto mode on (shift+tab to cycle) · PR #288 · ← 1 agent"].join("\n");
const flush = () => new Promise(resolve => setImmediate(resolve));

function parent(t, { harness = "claude", owner = "main", tree = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "claude-cleanup-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const [key, value] of Object.entries({ PI_CODING_AGENT_DIR: dir, PI_CHAT_PROJECT: dir, PI_CHAT_NAME: "main", PI_SUBAGENT: undefined, REX_BLOCK: "block:parent" })) {
		const old = process.env[key];
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
		t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
	}
	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 2 * grace });
	due(dir); // Skip unrelated daily housekeeping.
	const file = chatFile(dir, dir), files = join(dir, "launcher"), checkout = join(dir, "tree");
	mkdirSync(files); mkdirSync(checkout);
	const caughtUp = () => writeFileSync(join(files, "cursor"), String(sizeOf(file)));
	const worktree = tree ? { branch: "pi/worker", root: dir, path: checkout, cwd: checkout } : undefined;
	const add = (event) => change(file, (_, record, at) => record({ by: "main@aaaa", at, ...event }));
	add({ type: "agent", name: "worker", parent: owner, block, harness, files, worktree });
	caughtUp();
	const status = { state: "done", app: "claude-code", effective_app: "claude-code", updated_at: new Date().toISOString(), owner: { pid: 123 } };
	const probes = {
		program_status: { records: [status] }, process: { child: { pid: 123 }, foreground: { pid: 123 } },
		modes: { screen: "alternate" }, format: { content: screen, eof: true },
	};
	const session = { session_id: "session:test", active_window_id: "window:parent", windows: ["parent", "worker"].map(id => ({ window_id: `window:${id}`, layers: [{ layout: { block_id: `block:${id}` } }] })) };
	const events = {}, commands = {}, unexpected = [], closes = [];
	const state = { file, files, checkout, add, status, probes, session, closes, exit: 0, dirty: false };
	const ok = (data) => ({ code: 0, stdout: JSON.stringify(data), stderr: "" });
	const pi = {
		on: (name, fn) => { events[name] = fn; }, events: { emit() {}, on() {} }, registerTool: tool => { state.tool = tool; }, registerCommand: (name, cmd) => { commands[name] = cmd; },
		async exec(cmd, args) {
			if (tree && cmd === "git" && (args.includes("status") || args.includes("symbolic-ref"))) {
				if (args.includes("status")) await state.onStatus?.();
				return { code: 0, stderr: "", stdout: args.includes("status") ? state.dirty ? "?? result" : "" : "pi/worker" };
			}
			if (cmd === "rex") {
				if (args[1] === "inspect" && args[0] === "block") return args.at(-1) === state.missing ? { code: 3, stdout: "", stderr: "" } : ok({});
				if (args[1] === "call" && args[6] in probes) return ok(probes[args[6]]);
				if (args[0] === "session" && args[1] === "inspect") { state.duringProbe?.(); return ok(session); }
				if (args[1] === "close") { closes.push(args); await state.onClose?.(); return { code: state.exit }; }
			}
			unexpected.push([cmd, args]); throw Error("unexpected command");
		},
	};
	t.after(() => assert.deepEqual(unexpected, []));
	const ctx = { cwd: dir, isProjectTrusted: () => false, sessionManager: { getSessionId: () => "aaaa", getBranch: () => [] }, ui: { notify() {} } };
	const start = () => { worker(pi); events.session_start({}, ctx); };
	start();
	return Object.assign(state, {
		ctx, commands, caughtUp, tick: async ms => { t.mock.timers.tick(ms); await flush(); },
		shutdown: () => events.session_shutdown({}, ctx), reload: () => { state.shutdown(); start(); },
		report: () => add({ type: "message", report: true, id: readChat(file).nextId(), by: "worker@abcd", to: [owner], text: "done" }),
		followUp: () => add({ type: "message", id: readChat(file).nextId(), to: ["worker"], text: "more" }),
		gone: () => readChat(file).agents.get("worker").gone,
	});
}

test("the parent closes only the finished Claude block after five minutes, keeping its report and checkout", async t => {
	const f = parent(t, { tree: true });
	f.report();
	await f.tick(grace - period);
	assert.equal(f.closes.length, 0);
	await f.tick(period);
	assert.deepEqual(f.closes, [["block", "close", "-s", "session:test", "-w", "window:worker", block]]);
	assert.ok(f.gone() && existsSync(f.checkout));
	const log = readEvents(f.file, 0).events;
	assert.ok(log.at(-1).automatic && log.some(e => e.report));
	await f.tick(grace);
	assert.equal(f.closes.length, 1);
});

test("task completion needs an idle stop; another run and parent reload restart the grace period", async t => {
	const f = parent(t);
	f.add({ type: "task", id: 1, to: ["worker"] });
	f.add({ type: "claim", task: 1, by: "worker@abcd", epoch: 1, until: Date.now() + grace });
	f.add({ type: "settle", task: 1, by: "worker@abcd", epoch: 1, state: "completed" });
	await f.tick(grace);
	f.caughtUp();
	f.add({ type: "idle", by: "worker@abcd", name: "worker" });
	await f.tick(grace - period);
	f.followUp(); f.caughtUp(); f.report();
	await f.tick(grace - period);
	f.reload();
	await f.tick(grace - period);
	assert.equal(f.closes.length, 0);
	await f.tick(period);
	assert.ok(f.gone());
});

test("/agents can pin a finished Claude worker and unpin it with a fresh five minutes", async t => {
	const f = parent(t);
	f.report();
	const toggle = async action => {
		f.ctx.ui.select = async (_, options) => {
			if (options.length === 1) { assert.doesNotMatch(options[0], /manual close/); return options[0]; }
			assert.ok(options.includes(action)); return action;
		};
		await f.commands.agents.handler("", f.ctx);
	};
	await toggle("Keep open");
	await f.tick(grace);
	await toggle("Allow automatic cleanup");
	await f.tick(grace - period);
	assert.equal(f.closes.length, 0);
	await f.tick(period);
	assert.ok(f.gone());
});

for (const [why, interfere] of Object.entries({
	"busy hook": f => writeFileSync(join(f.files, "busy"), ""),
	"missing hook state": f => rmSync(f.files, { recursive: true }),
	"unanswered follow-up": f => f.followUp(),
	"follow-up not delivered before a competing report": f => { f.followUp(); f.report(); },
	"open task": f => f.add({ type: "task", id: 2, to: ["worker"], tell: [] }),
	"live descendant": f => f.add({ type: "agent", parent: "worker", name: "other", block: "block:other" }),
	"user input requested": f => f.add({ type: "prompt", name: "worker", waiting: true }),
	"dirty checkout": f => { f.dirty = true; },
	"active tab": f => { f.session.active_window_id = "window:worker"; },
	"new foreground process": f => { f.probes.process.foreground.pid++; },
	"Claude is running": f => { f.status.state = "running"; },
	"recent Rex activity": f => { f.status.updated_at = new Date(Date.now() + 1000).toISOString(); },
	"plain screen with stale scrollback": f => { f.probes.modes.screen = "normal"; },
	"truncated capture": f => { f.probes.format.eof = false; },
	"draft or suggestion": f => { f.probes.format.content = screen.replace("❯\u00a0", "❯\u00a0text"); },
	"whitespace draft": f => { f.probes.format.content = screen.replace("❯\u00a0", "❯\u00a0  "); },
	"multiline draft": f => { f.probes.format.content = screen.replace("❯", "❯\nsecond line"); },
	"unknown footer": f => { f.probes.format.content = screen + "\nwaiting for approval"; },
	"a pin while checking": f => { f.duringProbe = () => f.add({ type: "pin", name: "worker", keepOpen: true }); },
	"a follow-up while checking": f => { f.duringProbe = f.followUp; },
	"a new tab under the same name": f => { f.duringProbe = () => f.add({ type: "agent", name: "worker", block: "block:new" }); },
	"parent shutdown mid-check": f => { f.duringProbe = f.shutdown; },
})) {
	test(`Claude cleanup skips ${why}`, async t => {
		const f = parent(t, { tree: true }); f.report(); interfere(f);
		await f.tick(grace);
		assert.equal(f.closes.length, 0);
		assert.equal(f.gone(), false);
	});
}

for (const opts of [{ harness: "pi" }, { harness: "codex" }, { harness: "agy" }, { owner: "main-2" }]) {
	test(`parent leaves other workers alone: ${JSON.stringify(opts)}`, async t => {
		const f = parent(t, opts); f.report(); await f.tick(grace); assert.equal(f.closes.length, 0);
	});
}

test("a contended chat drops the close rather than waiting with a stale screen", async t => {
	const f = parent(t); f.report();
	let release, pending;
	f.duringProbe = () => { pending = change(f.file, () => new Promise(resolve => { release = resolve; })); };
	await f.tick(grace);
	f.duringProbe = undefined;
	f.session.active_window_id = "window:worker";
	release(); await pending;
	await f.tick(period);
	assert.equal(f.closes.length, 0);
	f.session.active_window_id = "window:parent";
	await f.tick(period);
	assert.equal(f.closes.length, 0);
	await f.tick(grace - period);
	assert.ok(f.gone());
});

test("an abandoned chat lock cannot permanently prevent cleanup", async t => {
	const f = parent(t); f.report();
	const lock = `${f.file}.lock`;
	f.duringProbe = () => { mkdirSync(lock); utimesSync(lock, 1, 1); };
	await f.tick(grace);
	assert.equal(f.closes.length, 0);
	f.duringProbe = undefined;
	await f.tick(period);
	assert.ok(f.gone());
});

test("a stalled Claude checkout does not stop normal keeper rounds", async t => {
	const f = parent(t, { tree: true }); f.report();
	f.add({ type: "agent", name: "other", parent: "main", block: "block:other" });
	let release;
	f.onStatus = () => new Promise(resolve => { release = resolve; });
	await f.tick(grace);
	f.missing = "block:other";
	await f.tick(period);
	assert.ok(readChat(f.file).agents.get("other").gone);
	release(); await flush();
	assert.ok(f.gone());
});

test("a rejected close releases the chat lock and retries without a false gone event", async t => {
	const f = parent(t); f.report();
	f.onClose = () => { throw Error("Rex unavailable"); };
	await f.tick(grace);
	assert.equal(f.gone(), false);
	assert.equal(existsSync(`${f.file}.lock`), false);
	f.onClose = undefined;
	await f.tick(period);
	assert.ok(f.gone());
});

for (const exit of [0, 1]) {
	test(`a delivery racing Rex close waits for its outcome (exit ${exit})`, async t => {
		const f = parent(t); f.report(); f.exit = exit;
		let release;
		f.onClose = () => new Promise(resolve => { release = resolve; });
		await f.tick(grace);
		assert.equal(f.closes.length, 1);
		assert.equal(f.gone(), false);
		const send = f.tool.execute("test", { action: "message", agent: "worker", message: "again" }, undefined, undefined, f.ctx);
		await flush();
		assert.equal(readChat(f.file).threads.length, 1);
		release();
		if (exit === 0) await assert.rejects(send, /closed before delivery/);
		else assert.match((await send).content[0].text, /Sent a message/);
		assert.equal(f.gone(), exit === 0);
		assert.equal(readChat(f.file).threads.length, exit === 0 ? 1 : 2);
	});
}
