import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import register from "../extensions/chat.ts";
import { change, chatFile, readEvents, say } from "../extensions/lib/chat.ts";
import { CHAT_VISIBLE } from "../extensions/lib/status-line.ts";

function temp(t) {
	const dir = mkdtempSync(join(tmpdir(), "pi-chat-recovery-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

const sender = { name: "other", id: "other@1234" };

test("a busy chat yields to timers, preserves write order, and releases the queue after failure", async t => {
	const file = join(temp(t), "log");
	mkdirSync(`${file}.lock`);
	const release = setTimeout(() => rmdirSync(`${file}.lock`), 40);
	t.after(() => clearTimeout(release));
	const first = say(file, sender, "one", []);
	const failed = change(file, () => { throw new Error("not committed"); });
	const second = say(file, sender, "two", []);
	assert.equal(readEvents(file, 0).events.length, 0);
	await assert.rejects(failed, /not committed/);
	assert.deepEqual(await Promise.all([first, second]), [1, 2]);
	assert.deepEqual(readEvents(file, 0).events.map(e => e.text), ["one", "two"]);
});

test("chat resumes animations before close paints and a previous close cannot uncover a new chat", async t => {
	const dir = temp(t), env = process.env;
	process.env = { ...env, PI_CODING_AGENT_DIR: dir, PI_CHAT_PROJECT: dir, PI_CHAT_PROJECT_TITLE: "Test" };
	t.after(() => { process.env = env; });
	t.mock.timers.enable({ apis: ["setInterval"] });
	const events = new EventEmitter(), visibility = [], commands = {};
	events.on(CHAT_VISIBLE, visible => visibility.push(visible));
	register({ events, on() {}, registerTool() {}, registerMessageRenderer() {}, registerShortcut() {},
		registerCommand(name, command) { commands[name] = command; } });
	let screen;
	const ctx = { mode: "tui", cwd: dir, sessionManager: { getSessionId: () => "abcd" }, ui: {
		custom: make => new Promise(resolve => {
			screen = make({ requestRender() {} }, {}, { matches: (data, name) => data === name }, () => {
				assert.equal(visibility.at(-1), false);
				resolve();
			});
		}),
	} };
	const first = commands.chat.handler("", ctx);
	screen.handleInput("tui.select.cancel");
	const second = commands.chat.handler("", ctx);
	await first;
	assert.deepEqual(visibility, [true, false, true]);
	screen.handleInput("tui.select.cancel");
	await second;
	assert.deepEqual(visibility, [true, false, true, false]);
});

test("a transient send error retries pending messages, not already delivered ones, and polling continues", async t => {
	const dir = temp(t);
	for (const [key, value] of Object.entries({ PI_CODING_AGENT_DIR: dir, PI_CHAT_PROJECT: dir, PI_SUBAGENT: "worker" })) {
		const old = process.env[key];
		process.env[key] = value;
		t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
	}
	t.mock.timers.enable({ apis: ["setInterval"] });
	const file = chatFile(dir, dir);
	const handlers = {}, delivered = [];
	let fail = true;
	register({
		on: (name, fn) => { handlers[name] = fn; }, events: { on() {}, emit() {} },
		registerTool() {}, registerCommand() {}, registerMessageRenderer() {}, registerShortcut() {},
		sendMessage({ details }) {
			if (fail && delivered.length === 1) { fail = false; throw new Error("temporarily unavailable"); }
			delivered.push(details.seq);
		},
	});
	const ctx = { cwd: dir, sessionManager: { getSessionId: () => "abcd" } };
	await handlers.session_start({ reason: "startup" }, ctx);
	for (const text of ["one", "two", "three"]) await say(file, sender, text, ["worker"]);
	t.mock.timers.tick(500);
	assert.deepEqual(delivered, [1]);
	t.mock.timers.tick(500);
	assert.deepEqual(delivered, [1, 2, 3]);
	assert.deepEqual(readEvents(file, 0).events.filter(e => e.type === "got").map(e => e.seq), delivered);
	await say(file, sender, "four", ["worker"]);
	t.mock.timers.tick(500);
	assert.equal(delivered.length, 4);
	await handlers.session_shutdown({}, ctx);
	await say(file, sender, "five", ["worker"]);
	t.mock.timers.tick(500);
	assert.equal(delivered.length, 4);
});
