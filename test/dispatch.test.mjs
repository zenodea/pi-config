import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { act } from "../extensions/lib/chat-act.ts";
import { change, ranForParent, readChat, report } from "../extensions/lib/chat.ts";
import { cancelUnstarted, combinedHead, inputs, isolated, plan } from "../extensions/lib/dispatch.ts";
import { startPi, toolResults } from "./harness.mjs";

const lead = { name: "main", id: "main@1111" };
const worker = { name: "one", id: "one@aaaa" };
const first = { agent: "one", task: "Build", isolate: true };
const second = { agent: "two", task: "Review", needs: ["one"], isolate: false };
function folder(t) {
	const dir = mkdtempSync(join(tmpdir(), "pi-dispatch-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("dispatch validates the entire batch before publishing, and isolates dependents too", async t => {
	const file = join(folder(t), "log");
	for (const bad of [first, { ...second, needs: ["missing"] }, { ...second, needs: ["one", "one"] }, { ...second, task: "  " }]) {
		await assert.rejects(async () => plan(file, lead, [first, bad]));
		assert.equal(readChat(file).seq, 0);
	}
	assert.equal(isolated("pi", ["read", "chat"]), false);
	for (const tools of [[], undefined, ["bash"], ["unknown"], ["edit"]]) assert.equal(isolated("pi", tools), true);
	assert.equal(isolated("claude", ["read"]), true);
	const jobs = await plan(file, lead, [first, second]);
	assert.equal(jobs[1].isolate, true);
	const chat = readChat(file);
	assert.equal(chat.state(chat.find(2), Date.now()), "waiting");
	await change(file, (_, add) => {
		add({ type: "agent", name: "one", dispatch: 1, by: lead.id });
		add({ type: "claim", by: "one", task: 1, epoch: 1, until: Date.now() + 5000 });
	});
	await report(file, worker, "main", "Outcome: failed\nResult: no input");
	const failed = readChat(file);
	assert.equal(failed.find(1).base, "failed");
	assert.equal(failed.state(failed.find(2), Date.now()), "waiting");
	assert.throws(() => inputs(failed, failed.find(2)), /Input #1/);
});

test("a new worker cannot use an old dispatch reservation; a late report cannot settle a reclaimed task", async t => {
	const file = join(folder(t), "log");
	const next = { ...worker, id: "one@bbbb" };
	await plan(file, lead, [first]);
	await change(file, (_, add, at) => {
		add({ type: "agent", name: "one", dispatch: 1, by: lead.id, block: "old" });
		add({ type: "claim", by: "one", task: 1, epoch: 1, until: at + 60000 });
		add({ type: "offer", by: lead.id, task: 1, to: ["one"], claimed: true });
		add({ type: "gone", name: "one", by: lead.id, resumable: true });
		add({ type: "agent", name: "one", by: lead.id, block: "new" });
	});
	assert.throws(() => act(file, next, false, { action: "complete", id: 1, outcome: "succeeded", text: "stale" }), /do not hold/);
	await act(file, next, false, { action: "claim", id: 1 });
	const old = process.env.PI_WORKER_ID;
	try {
		process.env.PI_WORKER_ID = "old";
		assert.throws(() => act(file, worker, false, { action: "claim", id: 1 }), /replaced/);
	} finally {
		if (old === undefined) delete process.env.PI_WORKER_ID;
		else process.env.PI_WORKER_ID = old;
	}
	await report(file, worker, "main", "Outcome: succeeded\nResult: stale", undefined, 0, "old");
	assert.equal(readChat(file).find(1).holder, next.id);
	assert.equal(readChat(file).threads.length, 1);
});

test("checkout setup reserves a name and pins its inputs; interim replies don't settle dispatches", async t => {
	const file = join(folder(t), "log");
	await plan(file, lead, [first, second]);
	const claim = (id, agent) => change(file, (_, add, at) => add({ type: "claim", by: agent, task: id, epoch: 1, until: at + 60_000 }));
	await claim(1, "one");
	await assert.rejects(async () => plan(file, lead, [first]), /already in use/);
	assert.throws(() => act(file, lead, false, { action: "channel", channel: "one" }), /Pick another/);
	assert.throws(() => act(file, lead, false, { action: "claim", id: 1 }), /reserved/);
	await change(file, (_, add, at) => {
		add({ type: "agent", name: "one", parent: "main", dispatch: 1, by: lead.id, at });
		add({ type: "offer", by: lead.id, at, task: 1, to: ["one"], claimed: true });
	});
	const asker = { from: "main", seq: readChat(file).seq, work: false };
	await act(file, worker, false, { action: "say", id: 1, text: "@main halfway there" });
	assert.ok(ranForParent(readChat(file), "one", "main", [asker]));
	await report(file, worker, "main", "Outcome: succeeded\nResult: ready");
	assert.ok(!ranForParent(readChat(file), "one", "main", [asker]));
	await claim(2, "two");
	assert.throws(() => act(file, lead, false, { action: "reopen", id: 1 }), /already supplied/);
	await change(file, (_, add, at) => add({ type: "settle", by: "two", task: 2, at, epoch: 1, state: "failed", text: "No checkout" }));
	assert.throws(() => act(file, lead, false, { action: "reopen", id: 2 }), /never started/);
	assert.equal(readChat(file).reserved("two"), undefined);
});

test("shutdown cancels queued and preparing jobs but never delivered work or another session's plan", async t => {
	const file = join(folder(t), "log");
	let unlock;
	const lock = change(file, () => new Promise(resolve => { unlock = resolve; }));
	let active = true;
	const late = plan(file, lead, [first], () => active);
	active = false;
	unlock();
	await lock;
	await assert.rejects(late, /session changed/);
	assert.equal(readChat(file).seq, 0);
	await plan(file, lead, [first, second, { ...first, agent: "three" }, { ...first, agent: "four" }]);
	await change(file, (_, add, at) => {
		for (const [task, by] of [[1, "one"], [3, "three"]]) add({ type: "claim", by, task, epoch: 1, until: at + 60_000 });
		add({ type: "offer", task: 1, by: lead.id, to: ["one"], at });
	});
	await cancelUnstarted(file, [1, 2, 3]);
	const chat = readChat(file);
	assert.deepEqual(chat.threads.map(t => t.base), ["claimed", "canceled", "canceled", "open"]);
	assert.equal(chat.reserved("three"), undefined);
});

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function init(dir) {
	git(dir, "init", "-q");
	writeFileSync(join(dir, "a"), "base\n");
	git(dir, "add", "a");
	git(dir, "commit", "-qm", "base");
	return git(dir, "rev-parse", "HEAD");
}

test("conflicts, moved heads, dirty workers and overlapping untracked files stop integration before checkout", async t => {
	const dir = folder(t);
	const base = init(dir);
	const pi = { exec: async (...args) => { try { return { code: 0, ...await promisify(execFile)(...args) }; } catch (error) { return error; } } };
	const sources = ["left", "right"].map(branch => {
		const path = join(dir, branch);
		git(dir, "worktree", "add", "-qb", branch, path);
		writeFileSync(join(path, "a"), branch);
		git(path, "commit", "-qam", branch);
		return { tree: { branch, path, root: dir }, head: git(path, "rev-parse", "HEAD") };
	});
	await assert.rejects(combinedHead(pi, dir, sources), /Conflicts: a/);
	const source = sources[0];
	writeFileSync(join(source.tree.path, "new"), "dirty");
	await assert.rejects(combinedHead(pi, dir, [source]), /outside its reported commit/);
	git(source.tree.path, "add", "new");
	git(source.tree.path, "commit", "-qm", "new");
	await assert.rejects(combinedHead(pi, dir, [source]), /moved/);
	source.head = git(source.tree.path, "rev-parse", "HEAD");
	writeFileSync(join(dir, "new"), "parent");
	await assert.rejects(combinedHead(pi, dir, [source]), /overlap/);
	assert.equal(git(dir, "rev-parse", "HEAD"), base);
	assert.equal(readFileSync(join(dir, "a"), "utf8"), "base\n");
});

test("real Pi workers commit separately and a reviewer sees both plus the parent's draft", async t => {
	const seen = new Map();
	let explicit = false;
	const pi = await startPi(({ system, last }) => {
		const name = /You are the subagent "(\w+)"/.exec(system)?.[1];
		if (!name) {
			if (last.text === "go") return { tool: "subagent", args: { action: "dispatch", workers: [
				{ agent: "api", profile: "backend", task: "Write api" }, { agent: "ui", profile: "frontend", task: "Write ui" },
				{ agent: "verify", profile: "reviewer", task: "Check both", needs: ["api", "ui"] },
				{ agent: "inspect", profile: "tester", task: "Check the reviewer's unchanged commit", needs: ["verify"] },
			] } };
			if (last.text.includes("Dispatched ") || last.text.includes("completed by api") || last.text.includes("completed by ui")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "ok" };
		}
		if (!seen.has(name)) {
			seen.set(name, last.text);
			const command = name === "verify" || name === "inspect" ? "paste -sd, api ui local" : `echo ${name} > ${name} && git add ${name} && git -c commit.gpgsign=false -c user.name=test -c user.email=test@localhost commit -qm ${name}`;
			return { tool: "bash", args: { command } };
		}
		if (name === "api" && !explicit) {
			explicit = true;
			return { tool: "chat", args: { action: "complete", id: 1, outcome: "succeeded", text: "API ready" } };
		}
		return { text: `Outcome: succeeded\nResult: ${name} saw ${last.text}` };
	}, { files: { "agent/guard.json": '{"yolo":true}' } });
	t.after(() => pi.close());
	const base = init(pi.cwd);
	writeFileSync(join(pi.cwd, "local"), "mine\n");
	const events = await pi.run("go");
	assert.match(toolResults(events, "subagent")[0].text, /Dispatched 4/);
	const notice = await pi.until(e => e.type === "message_end" && e.message.customType === "chat" && /#3 (?:failed|completed)/.test(e.message.content), { what: "the review" });
	assert.match(notice.message.content, /completed by verify[\s\S]*api\nui\nmine/);
	const final = await pi.until(e => e.type === "message_end" && e.message.customType === "chat" && /#4 (?:failed|completed)/.test(e.message.content), { what: "the downstream check" });
	assert.match(final.message.content, /completed by inspect[\s\S]*api\nui\nmine/);
	assert.equal(seen.size, 4);
	assert.ok(explicit);
	for (const offer of seen.values()) assert.match(offer, /Already claimed/);
	assert.equal(git(pi.cwd, "rev-parse", "HEAD"), base);
	assert.equal(git(pi.cwd, "status", "--porcelain"), "?? local");
});
