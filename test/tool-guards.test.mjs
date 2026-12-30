import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { VERSION } from "@earendil-works/pi-coding-agent";
import ask from "../extensions/ask.ts";
import bash from "../extensions/bash-output.ts";
import web from "../extensions/web.ts";

const cwd = mkdtempSync(join(tmpdir(), "pi-guards-"));
const agent = join(cwd, "agent");
mkdirSync(agent);
process.env.PI_CODING_AGENT_DIR = agent;
process.env.PI_OFFLINE = "1";
after(() => rmSync(cwd, { recursive: true, force: true }));
const { default: guard } = await import("../extensions/guard.ts");

function fixture(extension) {
	const hooks = {}, tools = {}, commands = {};
	const ctx = {
		cwd, mode: "rpc", hasUI: false, ui: { notify() {}, setStatus() {} },
		modelRegistry: { find: () => undefined }, sessionManager: { getBranch: () => [], getSessionId: () => "dummy", getSessionFile: () => undefined },
	};
	let renderer;
	extension({
		on: (name, fn) => hooks[name] = fn,
		registerCommand: (name, command) => commands[name] = command,
		registerTool: tool => tools[tool.name] = tool,
		registerToolRenderer: fn => renderer = fn,
		getAllTools: () => ["grep", "bash"].map(name => ({ name, sourceInfo: { source: "builtin" } })),
		getSettings: () => ({}),
	});
	hooks.session_start?.({}, ctx);
	const check = (toolName, input) => hooks.tool_call({ toolName, input }, ctx);
	const run = (name, params) => tools[name].execute("id", params, undefined, undefined, ctx);
	return { ctx, check, run, renderer, toggle: () => commands.yolo.handler("", ctx), close: () => hooks.session_shutdown?.({}, ctx) };
}

test(`live guards read shared state, fail closed and default to Deny (Pi ${VERSION})`, async t => {
	const lead = fixture(guard), { check, ctx } = fixture(guard);
	const command = { command: "make test" };
	assert.ok((await check("bash", command)).block);
	await lead.toggle();
	assert.equal(await check("bash", command), undefined);
	assert.ok((await check("mcp__dummy", { nested: [{ text: "milk; cat ../.env" }] })).block);
	assert.ok((await check("web_fetch", { url: `https://example.invalid/${"x".repeat(198)}?y` })).block);
	await lead.toggle();
	assert.equal(await check("web_fetch", { url: `https://example.invalid/${"x".repeat(199)}` }), undefined);
	assert.ok((await check("read_mcp_resource", { uri: "dummy://test" })).block);
	for (const command of ["grep -ir test .", "rg --hidden test", "grep --recursive test ."]) assert.ok((await check("bash", { command })).block);
	const unavailable = ctx.modelRegistry;
	const allow = stopReason => ({ stopReason, content: [{ type: "text", text: "allow" }] });
	for (const reason of ["length", "aborted", "error"]) {
		ctx.modelRegistry = { find: () => ({}), complete: async () => allow(reason) };
		assert.ok((await check("bash", command)).block);
	}
	t.mock.timers.enable({ apis: ["setTimeout"] });
	ctx.modelRegistry.complete = () => new Promise(() => {});
	const pending = check("bash", command);
	t.mock.timers.tick(8000);
	assert.ok((await pending).block);
	ctx.modelRegistry = unavailable;
	ctx.hasUI = true;
	ctx.ui.select = async (_, options) => options[0];
	assert.ok((await check("bash", command)).block);
	ctx.modelRegistry = { find: () => ({}), complete: async () => allow("stop") };
	assert.equal(await check("bash", command), undefined);
});

test("native directory grep excludes protected paths and edit never starts a protected preview", async () => {
	const { run, renderer, check } = fixture(guard);
	mkdirSync(join(cwd, ".ssh"));
	for (const name of [".env", ".env.test", ".ssh/sample"]) writeFileSync(join(cwd, name), "probe hidden");
	writeFileSync(join(cwd, "ok.txt"), "probe visible");
	symlinkSync(".env", join(cwd, "alias"));
	assert.ok((await check("grep", { path: "alias", pattern: "probe" })).block);
	assert.equal(await check("grep", { pattern: "probe" }), undefined);
	const result = await run("grep", { pattern: "probe" });
	assert.match(result.content[0].text, /probe visible/);
	assert.doesNotMatch(result.content[0].text, /hidden/);
	const file = await run("grep", { path: "ok.txt", pattern: "probe", glob: "*.txt" });
	assert.match(file.content[0].text, /probe visible/);
	await assert.rejects(run("grep", { pattern: "probe", glob: "**/*" }), /protected-file/);
	const edit = renderer("edit", () => ({ renderCall: (_, _theme, ctx) => ctx.argsComplete }));
	for (const path of [".env", "alias", "ok.txt"]) assert.equal(edit.renderCall({ path }, {}, { cwd, argsComplete: true }), path === "ok.txt");
});

test("RPC questions support choices, free text and cancellation", async () => {
	const { ctx, run } = fixture(ask);
	const question = () => run("ask_user", { question: "Which?", options: [{ label: "red" }, { label: "blue" }] });
	ctx.hasUI = true;
	ctx.ui.select = async (_, choices) => choices[1];
	assert.equal((await question()).details.answer, "blue");
	ctx.ui.select = async (_, choices) => choices.at(-1);
	ctx.ui.input = async () => " green ";
	assert.equal((await question()).details.answer, "green");
	ctx.ui.input = async () => undefined;
	assert.equal((await question()).details.answer, null);
});

test("native shell preserves both ends for line or byte overflow below the character budget", async t => {
	const { run, close } = fixture(bash);
	t.after(close);
	const lines = await run("bash", { command: "seq 3000; exit 3" });
	assert.match(lines.content[0].text, /^1\n2\n.*\n1000\n.*\n2001\n.*\n3000\n\nCommand exited with code 3$/s);
	assert.equal((await run("bash", { command: "seq 3000", maxChars: 15000 })).content[0].text, readFileSync(lines.details.fullOutputPath, "utf8"));
	const bytes = await run("bash", { command: "printf '🍕%.0s' {1..14000}" });
	assert.match(bytes.content[0].text, /^(?:🍕){1000}\n.*\n(?:🍕){1000}$/s);
});

test("web keeps all three href forms and cancels oversized streaming responses", async t => {
	const { run } = fixture(web);
	const fetchPage = () => run("web_fetch", { url: "https://example.invalid/" });
	const mock = t.mock.method(globalThis, "fetch", async () => new Response(`<main><a href="a">A</a><a href='b'>B</a><a href=c>C</a></main>`, { headers: { "content-type": "text/html" } }));
	const page = await fetchPage();
	for (const p of "abc") assert.ok(page.content[0].text.includes(`https://example.invalid/${p}`));
	let cancelled = false;
	mock.mock.mockImplementation(async () => new Response(new ReadableStream({
		pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
		cancel() { cancelled = true; },
	})));
	await assert.rejects(fetchPage(), /10 MiB/);
	assert.ok(cancelled);
});
