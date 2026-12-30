import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { act } from "../extensions/lib/chat-act.ts";
import { readChat, report } from "../extensions/lib/chat.ts";
import { guestRun, observedChecks, revision, snapshot } from "../extensions/lib/worker-evidence.ts";

test("worker observations: keep simple check names and codes but not arguments, shell tricks or help", () => {
	for (const command of [
		"node --test -h", "npm test -h", "tsc --version", "pytest --collect-only", "npx vitest -v", "cargo test --no-run",
		"npm test || true", "node --test file # && npm run build", "echo npm test", "make check &", "npm test; exit 0",
		"if cargo test; then echo ok; fi", "(cargo test)", "! cargo test", "echo $(cargo test)", "cargo test 'unfinished",
		"cat <<EOF\ncargo test\nEOF", "cat <<EOF\nno end\ncargo test", "zig build run -- test", "python3 latest.py",
		"python -c test_secret.py", "bash -c tests/install.sh",
	]) assert.deepEqual(observedChecks(command, 0), [], command);
	assert.deepEqual(observedChecks("node --test one.test.mjs", 0, true), [{ command: "node --test", exitCode: null, failed: true }]);
	assert.deepEqual(observedChecks("pytest -q", "0"), [{ command: "pytest", exitCode: null }]);
});

test("worker observations: wrappers and scripts keep only check names", () => {
	for (const [input, command] of [
		['node --test file "&& npm run build ignored"', "node --test"],
		["npm test --token=$SECRET", "npm test"],
		["npm run check && npm test -- secret", "npm run check && npm test"],
		["cd app && env CI=1 timeout -k 2 45s npm run test:unit", "npm run test:unit"],
		[`A=1 B='x y' xvfb-run -a -s "-screen 0 800x600x24" dbus-run-session -- zig build -j4 test --summary all`, "zig build -j4 test"],
		["zig build -Dtoken=secret test", "zig build test"],
		["nice -n 19 zig test src/a.zig", "zig test"],
		["uv run --offline --with msgpack pytest -v", "pytest"],
		["~/.venv/bin/python -B tests/host.py -v", "~/.venv/bin/python -B tests/host.py"],
		["python3 -m unittest -v", "python3 -m unittest"],
		["bash tests/install.sh --secret", "bash tests/install.sh"],
		[`T="$(cd a && echo ')')" cargo nextest run -p a`, "cargo nextest run"],
		["cat <<EOF; go vet ./...\ncargo clippy\nEOF", "go vet"],
		["cargo test > out.txt 2>&1; rc=$?; tail -5 log; exit $rc", "cargo test"],
	]) {
		for (const exitCode of [0, 1, null]) assert.deepEqual(observedChecks(input, exitCode), [{ command, exitCode }], input);
	}
});

test("worker observations: attribute compound exit codes only when they prove a result", () => {
	for (const [input, pass, fail] of [
		["npm ci && npm test", 0, null], ["npm test && git commit", 0, null],
		["npm test | tail", null, null], ["set -o pipefail; npm test | tail", 0, null],
		["npm test; true", null, null], ["set -e; npm test && echo ok; true", null, null],
		["npm test; rc=$?; rc=0; exit $rc", null, null], ["npm test; exit $?", 0, 1],
		["npm test; rc=$?; export rc=0; exit $rc", null, null],
	]) {
		assert.deepEqual(observedChecks(input, 0), [{ command: "npm test", exitCode: pass }], input);
		assert.deepEqual(observedChecks(input, 1, true), [{ command: "npm test", exitCode: fail }], input);
	}
	assert.deepEqual(observedChecks("set -euo pipefail\ncargo test | tail -5\ncargo clippy\necho ok", 0), [
		{ command: "cargo test", exitCode: 0 }, { command: "cargo clippy", exitCode: 0 },
	]);
});

test("guest observations: round-trip each normalized check, unknown exit and failed hook", t => {
	const state = mkdtempSync(join(tmpdir(), "guest-evidence-"));
	t.after(() => rmSync(state, { recursive: true, force: true }));
	const run = guestRun(state, state);
	run.start();
	run.observe('npm test; rc=$?; cargo clippy; exit "$rc"', 2, true);
	run.observe("uv run pytest -v && bash tests/install.sh secret", undefined, false);
	run.observe("timeout 30 npm test", undefined, true);
	assert.doesNotMatch(readFileSync(join(state, "checks.jsonl"), "utf8"), /secret|timeout|uv run|rc=/);
	assert.deepEqual(guestRun(state, state).read().checks, [
		{ command: "npm test", exitCode: 2 }, { command: "cargo clippy", exitCode: null },
		{ command: "pytest && bash tests/install.sh", exitCode: null }, { command: "npm test", exitCode: null, failed: true },
	]);
});

test("worker observations: report only committed paths inside this folder; replay structured replies and forget stale task evidence", async t => {
	const root = mkdtempSync(join(tmpdir(), "evidence-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, "project");
	mkdirSync(cwd);
	const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
	assert.equal(revision(cwd), undefined);
	git("init", "-q");
	git("commit", "--allow-empty", "-qm", "start");
	const base = revision(cwd);
	assert.equal(snapshot(cwd, base, []), undefined);
	writeFileSync(join(root, "sibling-private"), "");
	writeFileSync(join(cwd, "code.ts"), "change");
	git("add", ".");
	git("commit", "-qm", "changes");
	writeFileSync(join(cwd, "untracked"), "");
	const evidence = snapshot(cwd, base, []);
	assert.deepEqual(evidence.git, { base, head: revision(cwd), files: ["code.ts"] });
	const file = join(root, "chat.jsonl");
	const me = { id: "worker@1234", name: "worker" };
	await report(file, me, "main", "**Outcome: succeeded**\nResult: added\nChecks: skipped\nOpen: needs test", evidence);
	const thread = readChat(file).find(1);
	assert.match(thread.text, /Observed this run: HEAD .*no check observed/);
	assert.deepEqual(thread.worker, { outcome: "succeeded", result: "added", checks: "skipped", open: "needs test", observed: evidence });
	const call = params => act(file, me, false, params);
	await call({ action: "create", title: "test it" });
	await call({ action: "claim", id: 2 });
	await call({ action: "fail", id: 2, text: "no test", evidence });
	assert.deepEqual(readChat(file).find(2).worker.observed, evidence);
	await call({ action: "reopen", id: 2 });
	assert.equal(readChat(file).find(2).worker, undefined);
});
