import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createProject, legacyChatFile, lookupProject, projects } from "../extensions/lib/chat-projects.ts";

function fixture(t) {
	const base = mkdtempSync(join(tmpdir(), "pi-projects-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const cwd = join(base, "a", "b"), other = join(base, "a-b"), dir = join(base, "agent");
	mkdirSync(cwd, { recursive: true });
	mkdirSync(other);
	return { base, cwd, other, dir };
}

test("projects use canonical folder identity even when old chat filenames collide", t => {
	const { base, cwd, other, dir } = fixture(t);
	assert.equal(legacyChatFile(dir, cwd), legacyChatFile(dir, other));
	assert.deepEqual(projects(dir, cwd), []);
	assert.equal(existsSync(dir), false);
	const one = createProject(dir, cwd, "  Design  "), two = createProject(dir, cwd, "Design");
	assert.equal(one.title, "Design");
	assert.notEqual(one.id, two.id);
	assert.equal(one.key, `project:${one.id}`);
	const alias = join(base, "alias");
	symlinkSync(cwd, alias);
	assert.deepEqual(projects(dir, cwd), projects(dir, alias));
	assert.deepEqual(lookupProject(dir, alias, one.id), one);
	assert.deepEqual(projects(dir, other), []);
	assert.throws(() => lookupProject(dir, other, one.id), /No such project/);
	assert.equal(existsSync(legacyChatFile(dir, cwd)), false);
});

test("a pre-existing folder chat is opened in place and listing leaves its history alone", t => {
	const { cwd, dir } = fixture(t);
	mkdirSync(join(dir, "chats"), { recursive: true });
	const original = join(dir, "chats", `--${cwd.slice(1).replaceAll("/", "-")}--.jsonl`);
	writeFileSync(original, "old history\n");
	assert.deepEqual(lookupProject(dir, cwd, "folder"), { id: "folder", title: "Folder chat", key: cwd });
	const named = createProject(dir, cwd, "Folder chat");
	assert.notEqual(named.key, cwd);
	assert.equal(projects(dir, cwd).length, 2);
	assert.equal(readFileSync(original, "utf8"), "old history\n");
});

test("bad titles, unknown IDs and unfinished or malformed records aren't projects", t => {
	const { cwd, dir } = fixture(t);
	for (const bad of [null, " ", "invalid\nsecond", "x".repeat(121), "\x1b[2J"]) {
		assert.throws(() => createProject(dir, cwd, bad), /title/);
	}
	const valid = createProject(dir, cwd, "Valid");
	const folders = join(dir, "chats", "projects", "folders");
	const root = join(folders, readdirSync(folders)[0]);
	writeFileSync(join(root, ".unfinished.tmp"), "ignored");
	writeFileSync(join(root, "00000000-0000-4000-8000-000000000000"), "");
	assert.deepEqual(projects(dir, cwd), [valid]);
	for (const bad of ["", "folder", "../../outside", `project:${valid.id}`]) {
		assert.throws(() => lookupProject(dir, cwd, bad), /No such project/);
	}
});

test("concurrent creators publish all projects", async t => {
	const { cwd, dir } = fixture(t);
	const module = new URL("../extensions/lib/chat-projects.ts", import.meta.url).href;
	const script = `import { createProject } from ${JSON.stringify(module)}; for(let i=0;i<10;i++) createProject(process.argv[1],process.argv[2], 'Shared title');`;
	await Promise.all(Array.from({ length: 4 }, () => promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, dir, cwd])));
	const listed = projects(dir, cwd);
	assert.equal(listed.length, 40);
	assert.equal(new Set(listed.map(p => p.key)).size, 40);
	assert.deepEqual(projects(dir, cwd), listed);
});
