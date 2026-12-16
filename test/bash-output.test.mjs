import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPi, toolResults } from "./harness.mjs";

test("bash budgets the model's output without changing the command, exit code or saved text", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-output-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let args, received;
	const pi = await startPi(({ last }) => {
		if (last.role === "user") return { tool: "bash", args };
		received = last.text;
		return { text: "ok" };
	}, {
		settings: { shellCommandPrefix: "export MARK=HEAD" },
		files: { "agent/guard.json": '{"yolo":true}' },
		env: { TMPDIR: dir },
	});
	t.after(() => pi.close());
	async function run(command, maxChars) {
		args = { command, maxChars };
		const [result] = toolResults(await pi.run("go"), "bash");
		assert.equal(received, result.text);
		return result;
	}
	const print = (width) => `printf "$MARK%0${width}dTAIL" 0`;
	const output = (width) => `HEAD${"0".repeat(width)}TAIL`;
	assert.equal((await run(print(29_992))).text, output(29_992));
	const large = await run(print(29_993));
	const file = large.details.fullOutputPath;
	assert.equal(large.isError, false);
	assert.ok(large.text.startsWith(`HEAD${"0".repeat(996)}\n`));
	assert.ok(large.text.endsWith(`\n${"0".repeat(996)}TAIL`));
	assert.ok(large.text.includes(file) && large.text.length < 2300);
	assert.equal(readFileSync(file, "utf8"), output(29_993));
	assert.equal(statSync(file).mode & 0o077, 0);

	// Beyond even Pi's 1 MiB structured result: show the true beginning and reuse the original file.
	const native = await run(`${print(1_100_000)}; exit 7`, 8);
	assert.equal(native.isError, true);
	assert.match(native.text, /^HEAD\n.*\nTAIL\n\nCommand exited with code 7$/s);
	assert.equal(readFileSync(native.details.fullOutputPath, "utf8"), output(1_100_000));
	assert.equal(readdirSync(dir).filter((f) => f.startsWith("pi-bash-")).length, 2, "reuse Pi's existing file");
	assert.equal((await run(print(60_000), 70_000)).text, output(60_000));
	assert.match((await run("printf 'a🍕b🍕c'", 3)).text, /^a🍕\n.*\nc$/s);
	assert.equal((await run("printf ok")).text, "ok");
	assert.match((await run("ls .env")).text, /Blocked: the command touches secrets/);

	// A missing temp directory must not turn a successful command into a failure or lose its output.
	rmSync(dir, { recursive: true });
	const unsaved = await run("printf intact", 2);
	assert.equal(unsaved.isError, false);
	assert.match(unsaved.text, /^intact\s+Could not save the full output/);
	assert.deepEqual(pi.events.filter((event) => event.type === "extension_error"), []);
});

test("an extension must not turn bash on in a read-only tool selection", async (t) => {
	let tools;
	const pi = await startPi((request) => {
		tools = request.tools;
		return { text: "ok" };
	}, { settings: { defaultTools: ["read"] } });
	t.after(() => pi.close());
	await pi.run("go");
	assert.ok(tools.includes("read") && !tools.includes("bash"));
});
