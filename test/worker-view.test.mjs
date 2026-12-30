import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatWorkerEntry } from "../extensions/lib/worker-view.ts";

const assistant = (content, stopReason) => ({ type: "message", message: { role: "assistant", content, stopReason, errorMessage: "private" } });

test("only assistant text, tool names and known statuses reach the terminal", () => {
	const content = [
		{ type: "thinking", thinking: "private" },
		{ type: "text", text: "\x1b[31mhello\x1b[0m\nworld\x07\r\u009b\u202e" },
		{ type: "toolCall", name: "bash\x00", arguments: { command: "private" } },
	];
	assert.equal(formatWorkerEntry(assistant(content, "error")), "hello\nworld\n[tool: bash]\n[worker error]");
	for (const role of ["user", "toolResult"]) assert.equal(formatWorkerEntry({ type: "message", message: { role, content } }), "");
	assert.equal(formatWorkerEntry(assistant([null], "private")), "");
});

test("CLI waits for a session, reads history and follows split UTF-8 without writing", { timeout: 6000 }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "worker-view-"));
	const path = join(dir, "worker.jsonl");
	const cli = fileURLToPath(new URL("../extensions/lib/worker-view.ts", import.meta.url));
	const child = spawn(process.execPath, [cli, path, "worker\x1b[2J"], { stdio: ["ignore", "pipe", "inherit"] });
	t.after(() => {
		child.kill();
		rmSync(dir, { recursive: true });
	});
	const line = text => JSON.stringify(assistant([{ type: "text", text }])) + "\n";
	const data = Buffer.from("broken\n" + line("history") + line("next ✓"));
	const split = data.indexOf("✓") + 1;
	const output = child.stdout.setEncoding("utf8")[Symbol.asyncIterator]();
	assert.match((await output.next()).value, /^worker · read-only · Ctrl-C to exit/);
	assert.equal(existsSync(path), false);
	writeFileSync(path, data.subarray(0, split));
	assert.equal((await output.next()).value, "history\n");
	appendFileSync(path, data.subarray(split));
	assert.equal((await output.next()).value, "next ✓\n");
	const exit = once(child, "exit");
	child.kill("SIGINT");
	assert.deepEqual(await exit, [null, "SIGINT"]);
	assert.deepEqual(readFileSync(path), data);
});
