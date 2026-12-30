import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import streamRules from "../extensions/stream-rules.ts";
import { changedLines, correction, parseRule } from "../extensions/lib/stream-rules.ts";
import { lastReply, startPi, toolResults } from "./harness.mjs";

const rule = (scope, pattern, body, key = "condition") => `---\nscope: ${JSON.stringify(scope)}\n${key}: ${JSON.stringify(pattern)}\n---\n${body}\n`;
const logRule = rule("tool:edit(src/**/*.ts), tool:write(src/**/*.ts)", [String.raw`\bconsole\.log\(`], "Use the project logger.");
const textRule = rule("text", "^Certainly!", "Start with the answer.");
const castRule = rule("tool:edit(*.ts), tool:write(*.ts)", ["$VALUE as any"], "Narrow the type instead.", "astCondition");

test("Pi blocks only proposed code or bash matching a scoped rule, never old text, untouched context or tool results", async t => {
	const calls = [];
	const pi = await startPi(({ last, system }) => {
		calls.push({ last, system });
		if (last.role === "tool") return { text: "ok" };
		const path = last.text === "edit" ? pathToFileURL(join(pi.cwd, "src/index.ts")).href : "src/index.ts";
		switch (last.text) {
			case "fix": return { tool: "edit", args: { path, edits: [{ oldText: "console.log(1)\nconsole.log(2)\nend", newText: "console.log(1)\nlogger(2)\nend" }] } };
			case "edit": return { tool: "edit", args: { path, edits: [{ oldText: "logger(2)", newText: "logger(3)" }, { oldText: "end", newText: "console.log(4)" }] } };
			case "write": case "docs": return { tool: "write", args: { path: last.text === "write" ? pathToFileURL(join(pi.cwd, "src/sub/foo bar.ts")).href : "guide.md", content: "console.log(4)" } };
			case "bash": return { tool: "bash", args: { command: "echo secret-marker" } };
			case "read": return { tool: "read", args: { path } };
		}
	}, { args: ["--approve"], files: {
		".pi/rules/logger.md": logRule, ".pi/rules/bash.md": rule("tool:bash", "secret-marker", "Use a placeholder."),
		".pi/rules/adhd.md": rule("tool:write", "console", "Should not fire"), ".pi/rules/notes.md": "Not a rule.",
		"src/index.ts": "console.log(1)\nconsole.log(2)\nend",
	} });
	t.after(() => pi.close());
	for (const [prompt, tool] of [["fix", "edit"], ["docs", "write"], ["read", "read"]]) {
		assert.equal(toolResults(await pi.run(prompt), tool)[0].isError, false);
	}
	assert.ok(calls.every(({ system, last }) => !`${system}${last.text}`.includes("Use the project logger")));
	for (const [tool, reason] of [["edit", /project\/logger.*src\/index.ts.*replacement 2.*Use the project logger/], ["write", /project\/logger.*src\/sub\/foo bar.ts/], ["bash", /Use a placeholder/]]) {
		const [result] = toolResults(await pi.run(tool), tool);
		assert.equal(result.isError, true);
		assert.match(result.text, reason);
	}
	assert.equal(readFileSync(join(pi.cwd, "src/index.ts"), "utf8"), "console.log(1)\nlogger(2)\nend");
	assert.equal(existsSync(join(pi.cwd, "src/sub/foo bar.ts")), false);
	assert.equal(calls.length, 12);
});

test("edit hunks ignore unchanged interior lines without splitting new multiline code", () => {
	assert.deepEqual(changedLines({
		oldText: "before\r\nconsole.log(1)\r\nafter",
		newText: "first\nconsole.log(1)\nconsole.log(\n  2\n)",
	}), ["first", "console.log(\n  2\n)"]);
});

test("only a matched final reply gets one tool-free revision; the finalized reply and session history agree", async t => {
	const revisions = [];
	const pi = await startPi(({ last, tools, messages, system }) => {
		if (!tools.length) {
			revisions.push({ messages, system });
			return { text: last.text.endsWith("42") ? "42" : "Certainly! Still wrong." };
		}
		if (last.text === "plain") return { text: "Done.", thinking: "Certainly!" };
		return { text: `Certainly! ${last.text}` };
	}, { args: ["--approve"], persist: true, files: { ".pi/rules/terse.md": textRule } });
	t.after(() => pi.close());
	assert.equal(lastReply(await pi.run("plain")), "Done.");
	assert.equal(revisions.length, 0);
	assert.equal(lastReply(await pi.run("42")), "42");
	assert.equal(revisions.length, 1);
	assert.equal(revisions[0].messages.length, 1);
	assert.equal(revisions[0].messages[0].text, "Certainly! 42");
	assert.match(revisions[0].system, /Start with the answer/);
	const { entries } = await pi.request({ type: "get_entries" });
	assert.equal(entries.findLast(e => e.message?.role === "assistant").message.content.at(-1).text, "42");
	assert.ok(entries.some(e => e.type === "usage" && e.kind === "stream-rule") || pi.events.some(e => e.method === "notify" && /extra tokens/.test(e.message)));
	assert.equal(lastReply(await pi.run("unchanged")), "Certainly! unchanged");
	assert.equal(revisions.length, 2);
});

test("generating and approving a rule shows the exact file, activates it, and never overwrites it", async t => {
	let attempts = 0;
	const pi = await startPi(({ tools }) => {
		if (tools.length) return { text: "unexpected" };
		return { text: JSON.stringify({ name: "no-debug", scope: "tool:write(*.ts)", condition: "debugger", message: `Remove the breakpoint. #${++attempts}` }) };
	}, { args: ["--approve"], files: { ".pi/rules/README.md": "hello" } });
	t.after(() => pi.close());
	const command = message => pi.request({ type: "prompt", message });
	await command("/omfg avoid debugger in written TypeScript");
	const path = join(pi.cwd, ".pi/rules/no-debug.md");
	const saved = readFileSync(path, "utf8");
	assert.equal(saved, rule("tool:write(*.ts)", "debugger", "Remove the breakpoint. #1"));
	assert.ok(pi.events.some(e => e.method === "confirm" && e.title.includes(path) && e.message === saved));
	await command("/omfg avoid debugger in written TypeScript");
	assert.equal(readFileSync(path, "utf8"), saved);
	await command("/omfg test write src/test.ts debugger");
	assert.ok(pi.events.some(e => e.method === "notify" && /matched.*Remove the breakpoint/.test(e.message)));
	await command("/omfg disable project/no-debug");
	await command("/omfg test write src/test.ts debugger");
	assert.equal(pi.events.findLast(e => e.method === "notify").message, "No match");
	assert.equal(attempts, 2);
});

function setup(t, trusted = true) {
	const dir = mkdtempSync(join(tmpdir(), "pi-corrections-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
	const global = join(dir, "agent/rules"), project = join(dir, ".pi/rules");
	for (const path of [global, project]) mkdirSync(path, { recursive: true });
	if (trusted) writeFileSync(join(dir, "agent/trust.json"), JSON.stringify({ [dir]: true }));
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	const hooks = {}, notices = [], usage = [];
	let command;
	streamRules({ on: (name, handler) => { hooks[name] = handler; }, registerCommand: (_, cmd) => { command = cmd; }, appendUsage: entry => usage.push(entry) });
	const ctx = {
		cwd: dir, hasUI: true, model: { provider: "original", id: "one" }, modelRegistry: {}, hasPendingMessages: () => false, isProjectTrusted: () => trusted,
		ui: { select: async (_, choices) => choices[0], confirm: async () => true, notify: message => notices.push(message) },
	};
	return { ctx, global, project, hooks, notices, usage, run: args => command.handler(args, ctx) };
}

const reply = text => ({ role: "assistant", provider: "original", model: "one", content: [{ type: "text", text }], stopReason: "stop", usage: { totalTokens: 5 } });

test("untrusted project rules stay inert, global rules still apply, steering and abort keep the original", async t => {
	const { ctx, global, project, hooks, usage } = setup(t, false);
	writeFileSync(join(project, "ignored.md"), logRule);
	writeFileSync(join(global, "terse.md"), textRule);
	hooks.session_start({}, ctx);
	assert.equal(await hooks.tool_call({ toolName: "write", input: { path: "src/a.ts", content: "console.log(1)" } }, ctx), undefined);
	const original = { message: reply("Certainly! Yes.") };
	const controller = new AbortController();
	ctx.signal = controller.signal;
	ctx.modelRegistry.complete = async () => { ctx.hasPendingMessages = () => true; return reply("Yes."); };
	assert.equal(await hooks.message_end(original, ctx), undefined);
	assert.equal(usage.length, 1);
	ctx.hasPendingMessages = () => false;
	ctx.modelRegistry.complete = async (_, __, { signal }) => { controller.abort(); assert.ok(signal.aborted); return reply("Yes."); };
	assert.equal(await hooks.message_end(original, ctx), undefined);
	assert.equal(usage.length, 2);
	assert.equal(original.message.content[0].text, "Certainly! Yes.");
});

test("a draft never follows a live model switch, including during rule matching", async t => {
	const { ctx, global, hooks } = setup(t);
	writeFileSync(join(global, "terse.md"), textRule);
	hooks.session_start({}, ctx);
	const original = ctx.model;
	const calls = [];
	ctx.modelRegistry.complete = async model => { calls.push(model); return reply("Yes."); };
	const run = () => hooks.message_end({ message: reply("Certainly! Yes.") }, ctx);
	for (const other of [{ provider: "another", id: "one" }, { provider: "original", id: "two" }]) {
		ctx.model = other;
		assert.equal(await run(), undefined);
		ctx.model = original;
		const checking = run();
		ctx.model = other;
		assert.equal(await checking, undefined);
	}
	ctx.model = original;
	const steered = run();
	ctx.hasPendingMessages = () => true;
	assert.equal(await steered, undefined);
	assert.deepEqual(calls, []);
	ctx.hasPendingMessages = () => false;
	assert.equal((await run()).message.content[0].text, "Yes.");
	assert.deepEqual(calls, [original]);
});

test("a requested tool, truncated response or provider error never replaces the original or replays tools", async t => {
	const { ctx, global, hooks, notices } = setup(t);
	writeFileSync(join(global, "terse.md"), textRule);
	hooks.session_start({}, ctx);
	const message = reply("Certainly! Yes.");
	const toolCall = { type: "toolCall", name: "bash", arguments: { command: "echo unexpected" } };
	await hooks.message_end({ message: { ...message, content: [...message.content, toolCall] } }, ctx);
	assert.deepEqual(notices, []);
	for (const response of [{ ...message, content: [toolCall] }, { ...message, stopReason: "length" }, { ...message, stopReason: "error" }]) {
		ctx.modelRegistry.complete = async () => response;
		assert.equal(await hooks.message_end({ message }, ctx), undefined);
		assert.match(notices.at(-1), /Kept the original/);
	}
});

test("/omfg rejects invalid or unsafe proposals, cancellation and a project rules symlink", async t => {
	const { ctx, global, project, run, notices } = setup(t);
	const valid = { name: "no-cast", scope: "tool:edit(*.ts)", condition: "as any", message: "Narrow instead." };
	let confirmations = 0;
	ctx.ui.confirm = async () => { confirmations++; return false; };
	for (const invalid of [{ name: "../escape" }, { name: "adhd" }, { condition: "[" }, { scope: "tool:bash(*.ts)" }, { condition: ".*" }, { message: "\x1b[2J" }, { exec: "bad" }, {}]) {
		ctx.modelRegistry.complete = async () => reply(JSON.stringify({ ...valid, ...invalid }));
		await run("do not cast");
	}
	assert.equal(confirmations, 1);
	assert.equal(existsSync(join(project, "no-cast.md")), false);
	rmSync(project, { recursive: true });
	symlinkSync(global, project);
	ctx.ui.confirm = async () => true;
	await run("do not cast");
	assert.match(notices.at(-1), /symlink/);
	assert.equal(existsSync(join(global, "no-cast.md")), false);
});

test("a pathological regex is stopped and does not mask the next rule", async t => {
	const { ctx, notices } = setup(t);
	const rules = [parseRule("slow", rule("text", "^(a+)+$", "slow")), parseRule("fast", rule("text", "!", "fast"))];
	assert.match(await correction(rules, { tool: "text", sources: ["a".repeat(100) + "!"] }, ctx), /fast/);
	assert.match(notices[0], /timed out/);
});

const supported = (process.platform === "linux" && process.arch === "x64" && process.report.getReport().header.glibcVersionRuntime) || (process.platform === "darwin" && process.arch === "arm64");
test("ast previews are read-only; applying one runs edit corrections against the proposed code", { skip: !supported }, async t => {
	const path = "src/worker.ts";
	const source = "debug(x);\n";
	const args = { path, pattern: "debug($X)", replacement: "console.log($X)" };
	const pi = await startPi(({ last }) => last.role === "user" ? { tool: "ast", args } : { text: "done" }, {
		args: ["--approve"], files: { [path]: source, ".pi/rules/log.md": rule("tool:edit(src/**/*.ts)", "console.log($$$ARGS)", "Use the project logger.", "astCondition") },
	});
	t.after(() => pi.close());
	const [preview] = toolResults(await pi.run("preview"), "ast");
	args.apply = preview.text.match(/apply: (\w+)/)?.[1];
	assert.ok(args.apply, preview.text);
	const [applied] = toolResults(await pi.run("apply"), "ast");
	assert.equal(applied.isError, true);
	assert.match(applied.text, /project\/log.*Use the project logger/);
	assert.equal(readFileSync(join(pi.cwd, path), "utf8"), source);
});

test("/omfg accepts new language globs, refuses unknown ones and blocks Python print calls only", { skip: !supported }, async t => {
	const { ctx, run, notices, hooks } = setup(t);
	const proposal = glob => reply(JSON.stringify({ name: "no-print", scope: `tool:edit(*.${glob}), tool:write(*.${glob})`, astCondition: "print($$$ARGS)", message: "Use logging." }));
	ctx.ui.confirm = async () => true;
	ctx.modelRegistry.complete = async () => proposal("xyz");
	await run("use logging");
	assert.match(notices.at(-1), /supported ast-grep extension/);
	ctx.modelRegistry.complete = async () => proposal("py");
	await run("use Python logging");
	assert.match(notices.at(-1), /Active: project\/no-print/);
	const check = content => hooks.tool_call({ toolName: "write", input: { path: "foo.py", content } }, ctx);
	assert.equal(await check('s = "print(x)"'), undefined);
	assert.match((await check("print(x)")).reason, /Use logging/);
});

test("AST checks code, not examples in strings or other file types", { skip: !supported }, async t => {
	const { ctx } = setup(t);
	const rules = [parseRule("no-cast", castRule)];
	const check = (path, source) => correction(rules, { tool: "edit", path, sources: [source] }, ctx);
	assert.equal(await check("notes.md", "x as any"), undefined);
	assert.equal(await check("src/index.ts", "const example = 'x as any';"), undefined);
	assert.match(await check("src/index.ts", "const v = x as any;"), /Narrow the type/);
});
