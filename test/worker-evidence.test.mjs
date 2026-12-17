import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { act } from "../extensions/lib/chat-act.ts";
import { readChat, report } from "../extensions/lib/chat.ts";
import { observedCheck, revision, snapshot } from "../extensions/lib/worker-evidence.ts";

test("worker observations: keep simple check names and codes but not arguments, shell tricks or help", () => {
	for (const command of ["node --test -h", "npm test -h", "tsc --version", "pytest --collect-only", "npm test || true", "go test; true", "node --test file # && npm run build", 'node --test file "&& npm run build ignored"', "npm test | tail", "echo npm test", "npm test\ntrue", "npm test --token=$SECRET", "make check &"]) {
		assert.equal(observedCheck(command, 0), undefined, command);
	}
	assert.deepEqual(observedCheck("npm run check && npm test -- secret", 1), { command: "npm run check && npm test", exitCode: 1 });
	assert.deepEqual(observedCheck("node --test one.test.mjs", 0, true), { command: "node --test", exitCode: null, failed: true });
	assert.deepEqual(observedCheck("pytest -q", "0"), { command: "pytest", exitCode: null });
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
