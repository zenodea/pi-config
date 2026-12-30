import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { scratch } from "../extensions/lib/scratch.ts";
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
	const privateDir = (await run('printf %s "$TMPDIR"')).text;
	assert.ok(privateDir.startsWith(join(dir, "pi-scratch-")));
	assert.equal(statSync(privateDir).mode & 0o077, 0);
	assert.equal((await run('printf %s "$TMPDIR"')).text, privateDir);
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
	assert.equal(readdirSync(privateDir).filter((f) => f.startsWith("pi-bash-")).length, 2, "reuse Pi's existing file");
	assert.equal(readdirSync(dir).filter((f) => f.startsWith("pi-bash-")).length, 0);
	assert.equal((await run(print(60_000), 70_000)).text, output(60_000));
	assert.match((await run("printf 'a🍕b🍕c'", 3)).text, /^a🍕\n.*\nc$/s);
	assert.equal((await run("printf ok")).text, "ok");
	assert.match((await run("ls .env")).text, /Blocked: the command touches secrets/);
	args = { command: "seq 20000; sleep 3", timeout: 0.5 };
	const [timed] = toolResults(await pi.run("go"), "bash");
	assert.match(timed.text, /timed out/);
	assert.ok(timed.text.includes(`Full output: ${privateDir}/pi-bash-`));
	assert.equal(readdirSync(dir).filter(f => f.startsWith("pi-bash-")).length, 0);

	// A missing temp directory must not turn a successful command into a failure or lose its output.
	rmSync(dir, { recursive: true });
	const unsaved = await run("printf intact", 2);
	assert.equal(unsaved.isError, false);
	assert.match(unsaved.text, /^intact\s+Could not save the full output/);
	assert.deepEqual(pi.events.filter((event) => event.type === "extension_error"), []);
});

test("scratch cleanup only removes a marked private folder with its original identity", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-scratch-test-"));
	const saved = process.env.TMPDIR;
	process.env.TMPDIR = dir;
	t.after(() => {
		if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
		rmSync(dir, { force: true, recursive: true });
	});
	const abandoned = join(dir, "pi-scratch-2147483647-abcABC");
	mkdirSync(abandoned, { mode: 0o700 });
	const { dev, ino } = statSync(abandoned, { bigint: true });
	writeFileSync(join(abandoned, `.pi-scratch-${dev}-${ino}`), "");
	const untouched = join(dir, "pi-scratch-2147483647-newABC");
	mkdirSync(untouched, { mode: 0o700 });
	symlinkSync(untouched, join(dir, "pi-scratch-2147483647-symABC"));
	const a = scratch(), b = scratch();
	assert.equal(existsSync(abandoned), false);
	assert.ok(existsSync(untouched));
	assert.notEqual(a.path, b.path);
	renameSync(a.path, join(dir, "moved"));
	mkdirSync(a.path, { mode: 0o700 });
	a.close(); b.close();
	assert.ok(existsSync(a.path));
	assert.equal(existsSync(b.path), false);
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
