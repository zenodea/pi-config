import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import register from "../extensions/chat.ts";
import { liveTheme } from "../extensions/lib/live.ts";
import { change, chatFile, POLL, readEvents, report, say } from "../extensions/lib/chat.ts";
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

test("chat notices show one sender-colored ring; clicks and Ctrl+O reveal the original body", t => {
	initTheme("dark", false);
	t.mock.timers.enable({ apis: ["setInterval"] });
	let renderer;
	register({ events: new EventEmitter(), on() {}, registerTool() {}, registerShortcut() {}, registerCommand() {},
		registerMessageRenderer(_name, fn) { renderer = fn; } });
	const theme = liveTheme();
	const message = { timestamp: 1, details: { from: "you", seq: 2, brief: "msg\n\x1b[31mfrom you" }, content: "[chat #2 from you]\nHello" };
	const view = renderer(message, { expanded: false }, theme);
	const lines = () => view.render(80).map(stripTerminalSequences);
	assert.ok(view.render(80)[0].startsWith(theme.fg("syntaxKeyword", " ○  ")));
	assert.deepEqual(lines(), [" ○  chat · msg from you"]);
	const click = { type: "click", button: "left", y: 0 };
	view.handleMouse(click);
	assert.equal(lines()[1].trim(), "Hello");
	view.handleMouse(click);
	const forced = renderer(message, { expanded: true }, theme);
	assert.equal(forced.render(80).length, 2);
	forced.handleMouse(click);
	assert.equal(lines().length, 1);
	const legacy = renderer({ timestamp: 2, content: "No prefix" }, { expanded: false }, theme);
	legacy.handleMouse(click);
	assert.equal(stripTerminalSequences(legacy.render(80)[1]).trim(), "No prefix");
});

test("idle workers share one turn for nearby reports, never hold a question or carry a timer into a new session", async t => {
	const dir = temp(t), env = process.env;
	process.env = { ...env, PI_CODING_AGENT_DIR: dir, PI_CHAT_PROJECT: dir, PI_SUBAGENT: "worker" };
	t.after(() => { process.env = env; });
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const file = chatFile(dir, dir), events = new EventEmitter(), handlers = {}, delivered = [];
	register({
		on: (name, fn) => { handlers[name] = fn; }, events,
		registerTool() {}, registerCommand() {}, registerMessageRenderer() {}, registerShortcut() {},
		sendMessage({ content }, options) { delivered.push([content.split("\n").at(-1), options.deliverAs ?? (options.triggerTurn ? "trigger" : "retained")]); },
	});
	const ctx = { cwd: dir, sessionManager: { getSessionId: () => "abcd" }, isIdle: () => true };
	await handlers.session_start({ reason: "startup" }, ctx);
	const send = async text => { await report(file, sender, "worker", text); events.emit(POLL); };
	await send("one");
	t.mock.timers.tick(70);
	await send("two");
	t.mock.timers.tick(29);
	assert.deepEqual(delivered, []);
	t.mock.timers.tick(1);
	assert.deepEqual(delivered, [["two", "nextTurn"], ["one", "steer"]]);
	for (const result of ["What's next?", "more？", "Failed: stopped", "Outcome: failed"]) {
		const before = delivered.length;
		await send(result);
		assert.equal(delivered.length, before + 1);
	}
	await send("three");
	const count = delivered.length;
	await handlers.session_shutdown({ reason: "reload" }, ctx);
	assert.deepEqual(delivered.slice(count), [["three", "retained"]]);
	await handlers.session_start({ reason: "reload" }, ctx);
	t.mock.timers.tick(1000);
	assert.equal(delivered.length, count + 1);
	await handlers.session_shutdown({}, ctx);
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
