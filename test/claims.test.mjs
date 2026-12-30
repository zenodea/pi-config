import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { act } from "../extensions/lib/chat-act.ts";
import { keep, LEASE_MS, readChat } from "../extensions/lib/chat.ts";
import { copyChanges, onlyCopied } from "../extensions/lib/worktree.ts";

const lead = { id: "main@aaaa", name: "main" };
const worker = { id: "proc@bbbb", name: "proc" };
const restarted = { id: "proc@cccc", name: "proc" };

function chatWithClaim(claimedAgo) {
	const dir = mkdtempSync(join(tmpdir(), "claims-"));
	const file = join(dir, "chat.jsonl");
	const at = Date.now() - claimedAgo;
	const events = [
		{ type: "lead", by: lead.id, at, name: "main", block: "", pid: 1 },
		{ type: "task", by: lead.id, at, id: 1, title: "Build it", text: "", to: ["proc"] },
		{ type: "claim", by: worker.id, at, task: 1, epoch: 1, until: at + LEASE_MS },
	];
	writeFileSync(file, events.map((event) => `${JSON.stringify(event)}\n`).join(""));
	return { dir, file };
}

const state = (file) => {
	const chat = readChat(file);
	return chat.state(chat.find(1), Date.now());
};

test("a claim does not run out while the machine sleeps", () => {
	const { dir, file } = chatWithClaim(LEASE_MS + 60_000);
	try {
		keep(file, [], 40 * 60_000);
		assert.equal(state(file), "claimed");
		assert.equal(readFileSync(file, "utf8").includes('"lapse"'), false);
		keep(file, [], 40 * 60_000 - 5_000);
		const until = readChat(file).find(1).until;
		assert.ok(until - Date.now() < 45 * 60_000, "a second keeper waking from the same sleep does not extend it twice");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("without sleep, a silent claim still runs out", () => {
	const { dir, file } = chatWithClaim(LEASE_MS + 60_000);
	try {
		keep(file, []);
		assert.equal(state(file), "ready");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a different session with the same name must reclaim before settling", () => {
	const { dir, file } = chatWithClaim(60_000);
	try {
		assert.throws(() => act(file, restarted, false, { action: "complete", id: 1, outcome: "succeeded", text: "done" }), /Claim it first/);
		assert.match(act(file, restarted, false, { action: "claim", id: 1 }), /again/);
		assert.match(act(file, restarted, false, { action: "complete", id: 1, outcome: "succeeded", text: "done" }), /completed/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the author takes over a live claim, and the old holder can no longer settle it", () => {
	const { dir, file } = chatWithClaim(60_000);
	try {
		assert.match(act(file, lead, false, { action: "claim", id: 1 }), /Took over #1/);
		assert.throws(() => act(file, worker, false, { action: "complete", id: 1, outcome: "succeeded", text: "done" }), /You do not hold #1/);
		assert.match(act(file, lead, false, { action: "complete", id: 1, outcome: "succeeded", text: "merged" }), /completed/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("someone else cannot take a live claim", () => {
	const { dir, file } = chatWithClaim(60_000);
	try {
		assert.throws(() => act(file, { id: "other@dddd", name: "other" }, false, { action: "claim", id: 1 }), /cannot be claimed/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a worktree starts with the uncommitted changes, and only those do not keep it", () => {
	const dir = mkdtempSync(join(tmpdir(), "copy-"));
	const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
	try {
		const root = join(dir, "repo");
		const path = join(dir, "wt");
		execFileSync("git", ["init", "-q", root]);
		git(root, "config", "user.email", "test@example.com");
		git(root, "config", "user.name", "test");
		writeFileSync(join(root, "kept.txt"), "one\n");
		writeFileSync(join(root, "gone.txt"), "bye\n");
		git(root, "add", ".");
		git(root, "commit", "-qm", "base");
		appendFileSync(join(root, "kept.txt"), "two\n");
		rmSync(join(root, "gone.txt"));
		execFileSync("mkdir", ["-p", join(root, "new")]);
		writeFileSync(join(root, "new", "file.txt"), "fresh\n");
		symlinkSync("kept.txt", join(root, "link"));
		git(root, "worktree", "add", "-q", "-b", "pi/wt", path, "HEAD");

		const copied = copyChanges(root, path);
		assert.equal(typeof copied, "object", String(copied));
		assert.deepEqual(Object.keys(copied).sort(), ["gone.txt", "kept.txt", "link", "new/file.txt"]);
		assert.equal(readFileSync(join(path, "kept.txt"), "utf8"), "one\ntwo\n");
		assert.equal(readFileSync(join(path, "new", "file.txt"), "utf8"), "fresh\n");
		assert.equal(copied.link, "link:kept.txt", "a relative link must not lead back to the parent");

		const worktree = { root, path, branch: "pi/wt", cwd: path, copied };
		writeFileSync(join(path, "mine.txt"), "work\n");
		git(path, "add", "mine.txt");
		git(path, "commit", "-qm", "work");
		assert.equal(onlyCopied(worktree), true);
		rmSync(join(path, "link"));
		symlinkSync("./kept.txt", join(path, "link")); // A different link with the same file contents.
		assert.equal(onlyCopied(worktree), false);
		rmSync(join(path, "link"));
		appendFileSync(join(path, "kept.txt"), "three\n");
		assert.equal(onlyCopied(worktree), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
