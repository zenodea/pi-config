import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { act } from "../extensions/lib/chat-act.ts";
import { readChat } from "../extensions/lib/chat.ts";

const cli = fileURLToPath(new URL("../extensions/lib/chat-cli.ts", import.meta.url));

async function claimed(t) {
	const dir = mkdtempSync(join(tmpdir(), "pi-outcome-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "chat.jsonl");
	const call = async (args) => act(file, { id: "main@1234", name: "main" }, false, args);
	await call({ action: "plan", tasks: [{ key: "a", title: "build" }, { key: "b", title: "ship", needs: ["a"] }] });
	await call({ action: "claim", id: 1 });
	const states = () => { const chat = readChat(file); return [1, 2].map((id) => chat.state(chat.find(id), Date.now())); };
	return { file, call, states };
}

test("a task is completed only with an outcome and a result that agree; a refusal changes nothing", async (t) => {
	const { file, call, states } = await claimed(t);
	const before = readFileSync(file, "utf8");
	await assert.rejects(call({ action: "complete", id: 1, text: "done" }), /outcome is required/);
	await assert.rejects(call({ action: "complete", id: 1, outcome: "maybe", text: "done" }), /outcome is required/);
	await assert.rejects(call({ action: "complete", id: 1, outcome: "succeeded" }), /text is required/);
	await assert.rejects(call({ action: "complete", id: 1, outcome: "succeeded", text: "**Outcome: failed** (no build)" }), /the outcome is failed/);
	assert.equal(readFileSync(file, "utf8"), before);
	assert.equal(await call({ action: "complete", id: 1, outcome: "succeeded", text: "built" }), "#1 is completed. Now ready: #2.");
	assert.deepEqual(states(), ["completed", "ready"]);
});

test("a failed outcome fails the task and keeps what needs it waiting", async (t) => {
	const { call, states } = await claimed(t);
	await assert.rejects(call({ action: "complete", id: 1, outcome: "failed" }), /why it failed/);
	assert.equal(await call({ action: "complete", id: 1, outcome: "failed", text: "no compiler" }), "#1 is failed.");
	assert.deepEqual(states(), ["failed", "waiting"]);
});

test("pi-chat complete takes the outcome as a flag", async (t) => {
	const { file, states } = await claimed(t);
	const run = (...args) => execFileSync(process.execPath, [cli, "complete", "1", "no compiler", ...args], { env: { PI_CHAT_FILE: file, PI_CHAT_ID: "main@1234" }, encoding: "utf8", stdio: "pipe" });
	assert.throws(() => run(), /outcome is required/);
	assert.match(run("--outcome", "failed"), /#1 is failed\./);
	assert.deepEqual(states(), ["failed", "waiting"]);
});
