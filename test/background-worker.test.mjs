import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { chatFile, readChat } from "../extensions/lib/chat.ts";
import { hasRex, startPi, toolResults } from "./harness.mjs";

const task = args => ({ tool: "subagent", args: { agent: "helper", ...args } });
const project = "background-test";
const options = { persist: true, env: { PI_CHAT_PROJECT: project } };
const agent = pi => readChat(chatFile(pi.agentDir, project)).agents.get("helper");
const processExists = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function eventually(condition, what) {
	for (let i = 0; i < 200; i++) {
		if (condition()) return;
		await sleep(50);
	}
	assert.fail(`Timed out: ${what}`);
}

function main(last) {
	if (last.text === "go") return task({ profile: "general", message: "remember vanilla" });
	if (last.text === "more") return task({ message: "remember what?" });
	if (last.text === "stop" || last.text === "close" || last.text === "status") return task({ action: last.text });
	if (/^(Started|Sent a message to|Resumed) subagent/.test(last.text)) return task({ action: "wait" });
	return { text: "ok" };
}

test("unsaved work shares only a temporary chat and never starts a disk-backed child", async t => {
	let sawWorker = false;
	const pi = await startPi(({ system, last }) => {
		assert.doesNotMatch(system, /project-local-marker/);
		assert.match(system, /user-global-marker/);
		if (!system.includes("<subagent_role>")) return main(last);
		sawWorker = true;
		return { text: "Outcome: succeeded\nResult: unsaved" };
	}, { files: {
		"agent/AGENTS.md": "user-global-marker", "AGENTS.md": "project-local-marker", ".pi/agents/general.md": "---\ntools: []\n---\nproject-local-marker",
		"agent/extensions/test-storage.ts": `export default function(pi) {
			if (!process.env.PI_WORKER_ID) return;
			pi.on('session_start', async (_event, ctx) => {
				const { writeFileSync } = await import('node:fs');
				writeFileSync(ctx.cwd + '/storage', JSON.stringify({ saved: !!ctx.sessionManager.getSessionFile(), flags: process.argv.filter(a => ['--no-session','-na','-nc','--session'].includes(a)) }));
			});
		}`,
	} });
	t.after(() => pi.close());
	const result = toolResults(await pi.run("go"), "subagent");
	assert.ok(sawWorker, JSON.stringify(result));
	assert.deepEqual(JSON.parse(readFileSync(join(pi.cwd, "storage"), "utf8")), { saved: false, flags: ["--no-session", "-na", "-nc"] });
	for (const path of ["chats", "subagent-sessions"]) assert.equal(existsSync(join(pi.agentDir, path)), false, path);
});

for (const approved of [false, true]) test(`same-folder worker respects ${approved ? "explicit" : "missing"} startup approval even after .pi changes`, async t => {
	const seen = [];
	const pi = await startPi(({ system, last }) => {
		const child = system.includes("<subagent_role>");
		seen.push({ child, local: system.includes("project-local-marker"), global: system.includes("user-global-marker") });
		return child ? { text: "Outcome: succeeded\nResult: ok" } : main(last);
	}, { ...options, args: approved ? ["-a"] : [], files: { "agent/AGENTS.md": "user-global-marker", "AGENTS.md": "project-local-marker" } });
	t.after(() => pi.close());
	await pi.run("initial");
	const { mkdirSync } = await import("node:fs");
	mkdirSync(join(pi.cwd, ".pi/skills"), { recursive: true });
	await pi.run("go");
	assert.ok(seen.some(item => item.child));
	assert.ok(seen.every(item => item.local === approved && item.global), JSON.stringify(seen));
});

test("worker approvals go to the lead; denying and allowing affect only the requested command", async t => {
	let calls = 0;
	const replies = [];
	const pi = await startPi(({ system, last }) => {
		if (!system.includes("<subagent_role>")) return main(last);
		if (last.role === "tool") replies.push(last.text);
		if (calls++ === 0) return { tool: "bash", args: { command: "touch denied" } };
		if (calls === 2) return { tool: "bash", args: { command: "touch permitted" } };
		return { text: "Outcome: succeeded\nResult: answered" };
	}, { ...options, select: event => event.title.includes("touch permitted") ? "Allow" : "Deny" });
	t.after(() => pi.close());
	const events = await pi.run("go");
	const prompts = events.filter(e => e.method === "select" && e.options.includes("Allow"));
	assert.equal(prompts.length, 2, JSON.stringify(toolResults(events, "subagent")));
	for (const prompt of prompts) {
		assert.match(prompt.title, /^Worker helper · Run this command\?/);
		assert.equal(prompt.options[0], "Deny");
	}
	assert.match(replies[0], /denied/);
	assert.equal(existsSync(join(pi.cwd, "denied")), false);
	assert.equal(existsSync(join(pi.cwd, "permitted")), true);
	assert.equal(typeof agent(pi).cost, "number");
	const status = toolResults(await pi.run("status"), "subagent")[0].text;
	assert.match(status, /general · .* · \$\d+\.\d\d\]/);
});

// Move only the worker's clock forward after its first response; keep the real timers, RPC, file and wake path.
const fastIdle = `export default function(pi) {
	if (!process.env.PI_WORKER_ID) return;
	pi.on('session_start', async (_event,ctx) => {
		const { appendFileSync } = await import('node:fs');
		appendFileSync(ctx.cwd + '/pids', process.pid + '\\n');
	});
	pi.on('agent_settled', () => setTimeout(() => { const now = Date.now; Date.now = () => now() + 31000; }, 100));
}`;

for (const how of ["idle release", "switching away and back"]) test(`a follow-up after ${how} uses the saved conversation and close ends the worker`, async t => {
	const turns = [];
	const pi = await startPi(({ system, last, messages }) => {
		if (!system.includes("<subagent_role>")) return main(last);
		turns.push(messages.map(m => m.text));
		return { text: `Outcome: succeeded\nResult: child turn ${turns.length}` };
	}, { ...options, files: { "agent/extensions/test-clock.ts": fastIdle }, persist: true });
	t.after(() => pi.close());
	const pids = () => readFileSync(join(pi.cwd, "pids"), "utf8").trim().split("\n").map(Number);
	const first = await pi.run("go");
	assert.equal(turns.length, 1, JSON.stringify(toolResults(first, "subagent")));
	const transcript = agent(pi).transcript;
	assert.ok(transcript);
	if (how === "idle release") {
		await eventually(() => agent(pi).sleep !== undefined, "worker to sleep");
	} else {
		const { sessionFile } = await pi.request({ type: "get_state" });
		await pi.request({ type: "new_session" });
		assert.ok(agent(pi).gone && agent(pi).resumable);
		await pi.request({ type: "switch_session", sessionPath: sessionFile });
	}
	await eventually(() => !processExists(pids()[0]), "first process to exit");
	const second = await pi.run("more");
	assert.equal(turns.length, 2, JSON.stringify(toolResults(second, "subagent")));
	assert.match(turns[1].join("\n"), /remember vanilla[\s\S]*child turn 1[\s\S]*remember what/);
	assert.equal(agent(pi).transcript, transcript);
	assert.equal(agent(pi).sleep, undefined);
	assert.equal(pids().length, 2);
	const closed = await pi.run("close");
	assert.match(toolResults(closed, "subagent")[0].text, /Closed subagent/);
	assert.equal(processExists(pids()[1]), false);
	assert.ok(agent(pi).gone && !agent(pi).resumable);
});

test("a saved dispatch waits for explicit continuation and its retried dependency across sessions", async t => {
	const calls = [];
	const pi = await startPi(({ last, system }) => {
		if (system.includes("<subagent_role>")) {
			calls.push(last.text);
			return { text: calls.length === 1 ? "Outcome: failed\nResult: not yet" : "Outcome: succeeded\nResult: ok" };
		}
		if (last.text === "plan") return { tool: "subagent", args: { action: "dispatch", workers: [
			{ agent: "one", profile: "reader", task: "report first" }, { agent: "two", profile: "reader", task: "then verify", needs: ["one"] },
		] } };
		if (last.text === "retry") return { tool: "chat", args: { action: "reopen", id: 1 } };
		if (last.text.startsWith("#1 is ready.")) return { tool: "subagent", args: { agent: "one", task: 1 } };
		return { text: "ok" };
	}, { ...options, files: { "agent/agents/reader.md": "---\nname: reader\ndescription: check\ntools: read, chat\n---\nCheck." } });
	t.after(() => pi.close());
	const state = id => readChat(chatFile(pi.agentDir, project)).find(id)?.base;
	const plan = await pi.run("plan");
	assert.match(toolResults(plan, "subagent")[0].text, /Dispatched/);
	await eventually(() => state(1) === "failed", "first failed report");
	const { sessionFile } = await pi.request({ type: "get_state" });
	await pi.request({ type: "new_session" });
	assert.equal(state(2), "open");
	await pi.request({ type: "prompt", message: "/agents continue" });
	await pi.request({ type: "switch_session", sessionPath: sessionFile });
	const retry = await pi.run("retry");
	assert.match(toolResults(retry, "subagent")[0]?.text ?? JSON.stringify(toolResults(retry, "chat")), /Resumed/);
	await eventually(() => state(1) === "completed", "retried report");
	assert.equal(state(2), "open");
	assert.equal(calls.length, 2);
	await pi.request({ type: "prompt", message: "/agents continue" });
	await eventually(() => state(2) === "completed", "reviewer to resume");
	assert.equal(calls.length, 3);
	assert.match(calls[2], /then verify/);
});

test("a worker crash releases wait and tells the lead instead of reporting success", async t => {
	const pi = await startPi(({ last }) => main(last), {
		...options, files: { "agent/extensions/crash.ts": `export default function(pi) {
			if (process.env.PI_WORKER_ID) pi.on('before_agent_start', () => process.exit(19));
		}` },
	});
	t.after(() => pi.close());
	await pi.run("go");
	await pi.until(e => e.type === "message_end" && e.message.customType === "chat" && e.message.content.includes("helper exited"), { what: "crash notice" });
	assert.ok(agent(pi).gone);
	assert.ok(!readChat(chatFile(pi.agentDir, project)).threads.some(thread => thread.report));
});

test("stop interrupts a running worker and a follow-up uses the same process", async t => {
	let childCalls = 0;
	const pi = await startPi(({ system, last }) => {
		if (system.includes("<subagent_role>")) {
			childCalls++;
			return childCalls === 1 ? { text: "not sent", delay: 3500 } : { text: "Outcome: succeeded\nResult: resumed" };
		}
		if (last.text.startsWith("Started subagent")) return { text: "ok" };
		return main(last);
	}, options);
	t.after(() => pi.close());
	await pi.run("go");
	await eventually(() => childCalls > 0, "worker to start");
	const id = agent(pi).block;
	await pi.run("stop");
	await eventually(() => agent(pi).stopped && !agent(pi).running, "worker to stop");
	const again = await pi.run("more");
	assert.match(JSON.stringify(toolResults(again, "subagent")), /result arrived/);
	assert.equal(agent(pi).block, id);
	assert.equal(childCalls, 2);
	assert.ok(!agent(pi).stopped);
});

test("inside Rex a worker creates no windows until the user asks for a read-only viewer", { skip: !hasRex }, async t => {
	let preview = true;
	const pi = await startPi(({ system, last }) => system.includes("<subagent_role>") ? { text: "Outcome: succeeded\nResult: viewer check" } : main(last), {
		...options, rex: true, select: e => e.options.includes("Recent activity") ? (preview ? "Recent activity" : "Watch in Rex (read only)") : e.options[0],
	});
	t.after(() => pi.close());
	const rex = (...args) => execFileSync("rex", [...args, "-s", pi.rexSession], { encoding: "utf8" }).trim();
	const windows = () => rex("window", "ls", "-q").split("\n");
	const original = windows();
	await pi.run("go");
	assert.deepEqual(windows(), original);
	await pi.request({ type: "prompt", message: "/agents" });
	assert.ok(pi.events.some(e => e.method === "notify" && e.message.includes("viewer check")));
	assert.deepEqual(windows(), original);
	preview = false;
	await pi.request({ type: "prompt", message: "/agents" });
	assert.equal(windows().length, original.length + 1);
	await eventually(() => rex("capture", "--trim").includes("viewer check"), "Rex to show worker output");
	assert.match(rex("capture", "--trim"), /read-only/);
});

test("an authorized worker can delegate; closing its team shuts down both processes", async t => {
	const pi = await startPi(({ system, last }) => {
		if (system.includes('subagent "leaf"')) return { text: "Outcome: succeeded\nResult: leaf done" };
		if (system.includes('subagent "helper"')) {
			if (last.text.includes("remember vanilla")) return { tool: "subagent", args: { agent: "leaf", profile: "general", message: "check it" } };
			if (last.text.startsWith("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "Outcome: succeeded\nResult: nested" };
		}
		return last.text === "go" ? task({ profile: "nested", message: "remember vanilla" }) : main(last);
	}, { ...options, files: { "agent/agents/nested.md": "---\ndescription: may delegate\ntools: subagent, chat\n---\nDelegate.", "agent/extensions/pids.ts": fastIdle } });
	t.after(() => pi.close());
	await pi.run("go");
	const read = () => readChat(chatFile(pi.agentDir, project)).agents.get("leaf");
	assert.equal(read()?.parent, "helper");
	const closed = await pi.run("close");
	assert.match(toolResults(closed, "subagent")[0].text, /Closed with it: leaf/);
	assert.ok(read().gone && !read().resumable);
	assert.ok(agent(pi).gone);
	const pids = readFileSync(join(pi.cwd, "pids"), "utf8").trim().split("\n").map(Number);
	assert.equal(pids.length, 2);
	assert.ok(!pids.some(processExists));
});

test("a changed profile cannot give a saved read-only worker new permissions", async t => {
	let calls = 0;
	const pi = await startPi(({ system, last }) => {
		if (system.includes("<subagent_role>")) { calls++; return { text: "Outcome: succeeded\nResult: done" }; }
		if (last.text === "go") return { tool: "subagent", args: { action: "dispatch", workers: [{ agent: "helper", profile: "custom", task: "inspect" }] } };
		if (last.text.startsWith("Dispatched")) return task({ action: "wait" });
		return main(last);
	}, { ...options, persist: true, files: { "agent/agents/custom.md": "---\ndescription: review\ntools: read, chat\n---\nRead only." } });
	t.after(() => pi.close());
	await pi.run("go");
	assert.equal(agent(pi).worktree, undefined);
	const { sessionFile } = await pi.request({ type: "get_state" });
	await pi.request({ type: "new_session" });
	writeFileSync(join(pi.agentDir, "agents/custom.md"), "---\ndescription: write\ntools: read, write, bash, chat\n---\nEdit files.");
	await pi.request({ type: "switch_session", sessionPath: sessionFile });
	assert.match(toolResults(await pi.run("more"), "subagent")[0].text, /profile or available tools.*changed/);
	assert.equal(calls, 1);
});

for (const action of ["more", "close"]) test(`worker ${action} leaves a replacement checkout alone`, async t => {
	let calls = 0;
	const pi = await startPi(({ system, last }) => {
		if (system.includes("<subagent_role>")) { calls++; return { text: "Outcome: succeeded\nResult: done" }; }
		return last.text === "go" ? task({ message: "go", profile: "general", worktree: "new" }) : main(last);
	}, { ...options, files: { "agent/extensions/test-clock.ts": fastIdle } });
	t.after(() => pi.close());
	const git = (...args) => execFileSync("git", ["-C", pi.cwd, "-c", "user.email=test@localhost", "-c", "user.name=test", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" });
	git("init", "-q");
	git("commit", "--allow-empty", "-qm", "base");
	await pi.run("go");
	await eventually(() => agent(pi)?.sleep !== undefined, "worker to release its checkout process");
	const { path } = agent(pi).worktree;
	git("worktree", "remove", "--force", path);
	git("worktree", "add", "-b", "someone-else", path);
	await pi.run(action);
	await eventually(() => agent(pi).gone, "worker to close");
	assert.equal(calls, 1);
	assert.equal(git("-C", path, "branch", "--show-current").toString().trim(), "someone-else");
});

test("guest programs fail before launch outside Rex", async t => {
	const pi = await startPi(({ last }) => last.text === "go" ? task({ profile: "general", harness: "claude", message: "test" }) : { text: "ok" }, options);
	t.after(() => pi.close());
	assert.match(toolResults(await pi.run("go"), "subagent")[0].text, /claude needs a Rex tab/);
	assert.equal(agent(pi), undefined);
});
