import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { copyChanges } from "../extensions/lib/worktree.ts";
import { clean, due, given, OLD_MS, reasonToKeep } from "../extensions/lib/worktree-clean.ts";

const LATER = Date.now() + OLD_MS + 60_000;

/** A repository with one worker checkout whose worker is gone. `before` runs before it is made. */
function setup(t, before = () => {}) {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pi-clean-")));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "project");
	const path = join(base, "project-wt", "p", "w");
	const run = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8", stdio: "pipe" });
	mkdirSync(root);
	run(root, "init", "-q");
	writeFileSync(join(root, "a.txt"), "a\n");
	writeFileSync(join(root, ".gitignore"), ".env\nnode_modules\n");
	run(root, "add", ".");
	run(root, "commit", "-qm", "a");
	before(root, run);
	run(root, "worktree", "add", "-q", "-b", "pi/w", path);
	const copied = copyChanges(root, path);
	const agentDir = join(base, "agent");
	mkdirSync(join(agentDir, "chats", "projects"), { recursive: true });
	const log = (...events) => writeFileSync(join(agentDir, "chats", "projects", "c.jsonl"), events.map((event) => `${JSON.stringify(event)}\n`).join(""));
	const started = { type: "agent", name: "w", at: 1, block: "", worktree: { root, path, branch: "pi/w", cwd: path, copied } };
	log(started, { type: "gone", name: "w", at: 2 });
	const why = (now = LATER, folders = []) => reasonToKeep(given(agentDir)[0], now, folders);
	return { base, root, path, agentDir, run, log, started, why };
}

test("an old checkout with nothing of its own goes, and its unmerged branch stays", async (t) => {
	const { root, path, agentDir, run } = setup(t);
	writeFileSync(join(path, "b.txt"), "b\n");
	run(path, "add", ".");
	run(path, "commit", "-qm", "b");
	mkdirSync(join(path, "node_modules"));
	writeFileSync(join(path, "node_modules", "x"), "x");
	assert.deepEqual((await clean(agentDir, { dry: true, now: LATER })).removed, [path]);
	assert.equal(existsSync(path), true, "a dry run removes nothing");
	assert.deepEqual(await clean(agentDir, { now: LATER }), { removed: [path], kept: [] });
	assert.equal(existsSync(path), false);
	assert.match(run(root, "log", "--oneline", "pi/w"), / b\n/);
	assert.equal(existsSync(join(root, "a.txt")), true);
});

test("it stays while it is recent, in use, or its worker may still be there", async (t) => {
	const { path, agentDir, log, started, why } = setup(t);
	assert.match(why(Date.now()), /last 7 days/);
	assert.match(why(LATER, [join(path, "src")]), /process/);
	assert.match(reasonToKeep(given(agentDir)[0], LATER, undefined), /cannot see/);
	log(started);
	assert.deepEqual(given(agentDir)[0].blocks, [""]);
});

test("it stays when something in it exists nowhere else", (t) => {
	const { path, run, why } = setup(t);
	writeFileSync(join(path, ".env"), "SECRET=1");
	assert.match(why(), /ignores \.env/);
	rmSync(join(path, ".env"));
	writeFileSync(join(path, "new.txt"), "new");
	assert.match(why(), /uncommitted/);
	rmSync(join(path, "new.txt"));
	assert.equal(why(), undefined);
	run(path, "checkout", "-q", "--detach");
	run(path, "commit", "-q", "--allow-empty", "-m", "loose");
	assert.match(why(), /no branch/);
});

test("files copied in at the start go with it only while the repository still has them", async (t) => {
	const { root, path, agentDir, run, why } = setup(t, (root) => {
		writeFileSync(join(root, "a.txt"), "edited\n");
		writeFileSync(join(root, "draft.md"), "draft\n");
	});
	assert.equal(readFileSync(join(path, "draft.md"), "utf8"), "draft\n");
	assert.equal(why(), undefined, "the main checkout has the same files");
	rmSync(join(root, "draft.md"));
	assert.match(why(), /last copy of draft\.md/);
	writeFileSync(join(root, "draft.md"), "draft\n");
	run(root, "add", ".");
	run(root, "commit", "-qm", "kept");
	writeFileSync(join(root, "draft.md"), "moved on\n");
	assert.equal(why(), undefined, "a commit has them");
	writeFileSync(join(path, "draft.md"), "worker's own edit\n");
	assert.match(why(), /uncommitted/);
	writeFileSync(join(path, "draft.md"), "draft\n");
	assert.deepEqual((await clean(agentDir, { now: LATER })).removed, [path]);
});

test("a log that names another folder cannot make it delete one", (t) => {
	const { base, root, started, log, agentDir } = setup(t);
	mkdirSync(join(base, "precious"));
	for (const path of [join(base, "precious"), root, `${root}-wt/../precious`]) {
		log({ ...started, worktree: { ...started.worktree, path } }, { type: "gone", name: "w", at: 2 });
		assert.ok(reasonToKeep(given(agentDir)[0], LATER, []), path);
	}
});

test("one session a day does it", (t) => {
	const base = mkdtempSync(join(tmpdir(), "pi-clean-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const day = 24 * 60 * 60_000;
	assert.deepEqual([due(base, day), due(base, day + 5), due(base, 2 * day), due(base, 2 * day)], [true, false, true, false]);
});
