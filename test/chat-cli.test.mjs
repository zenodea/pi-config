import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../extensions/lib/chat-cli.ts", import.meta.url));
const message = (id, text) => JSON.stringify({ type: "message", id, by: "main@1234", at: 1, to: ["worker"], text });

function fixture(t) {
	const state = mkdtempSync(join(tmpdir(), "pi-chat-cli-"));
	t.after(() => rmSync(state, { recursive: true, force: true }));
	const file = join(state, "chat.jsonl");
	const old = `${message(1, "prior message")}\n`;
	writeFileSync(file, old);
	const env = { PI_CHAT_FILE: file, PI_CHAT_STATE: state, PI_CHAT_ID: "worker@abcd", PI_CHAT_FROM: String(Buffer.byteLength(old)) };
	const hook = (kind) => exec(process.execPath, [cli, "hook", kind], { env, timeout: 10_000 });
	return { state, file, cursor: join(state, "cursor"), hook, start: env.PI_CHAT_FROM };
}

test("caught-up Claude hook leaves the cursor and chat lock untouched; watch still wakes for new mail", async (t) => {
	const { state, file, cursor, hook, start } = fixture(t);
	// A hook that tried to acquire the lock would remove this stale directory.
	const lock = `${file}.lock`;
	mkdirSync(lock);
	utimesSync(lock, 1, 1);
	assert.equal((await hook("post-tool")).stdout, "");
	assert.equal(existsSync(lock), true);
	assert.equal(existsSync(cursor), false);

	writeFileSync(cursor, start);
	utimesSync(cursor, 1, 1);
	assert.equal((await hook("post-tool")).stdout, "");
	assert.equal(statSync(cursor).mtimeMs, 1000);
	assert.equal(existsSync(lock), true);
	appendFileSync(file, `${message(2, "wake up")}\n`);
	await assert.rejects(hook("watch"), { code: 2, stderr: "[chat #2 from main@1234 to worker]\nwake up" });
	assert.equal(existsSync(join(state, "busy")), true);
});

test("competing Claude hooks deliver a finished line once, with one receipt", async (t) => {
	const { file, cursor, hook, start } = fixture(t);
	appendFileSync(file, message(2, "new message"));
	assert.equal((await hook("post-tool")).stdout, "");
	assert.equal(readFileSync(cursor, "utf8"), start);
	appendFileSync(file, "\n");
	const results = await Promise.all([hook("post-tool"), hook("post-tool")]);
	const notices = results.map(({ stdout }) => stdout).filter(Boolean);
	assert.equal(notices.length, 1);
	assert.equal(JSON.parse(notices[0]).hookSpecificOutput.additionalContext, "[chat #2 from main@1234 to worker]\nnew message");
	const events = readFileSync(file, "utf8").trimEnd().split("\n").map(JSON.parse);
	assert.deepEqual(events.filter((e) => e.type === "got").map((e) => [e.by, e.seq]), [["worker@abcd", 2]]);
});
