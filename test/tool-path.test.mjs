import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { literalPaths, toolPath } from "../extensions/lib/tool-path.ts";

function folder(t) {
	const dir = mkdtempSync(join(tmpdir(), "pi-tool-path-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("tool paths match the installed Pi's spelling for new files and existing variants", t => {
	const cwd = folder(t);
	assert.equal(toolPath(cwd, "@main.ts", "write"), join(cwd, literalPaths ? "@main.ts" : "main.ts"));
	const name = "my\u202ffile.ts";
	writeFileSync(join(cwd, "my file.ts"), "");
	assert.equal(toolPath(cwd, name, "read"), join(cwd, "my file.ts"));
	writeFileSync(join(cwd, name), "");
	assert.equal(toolPath(cwd, name, "edit"), join(cwd, literalPaths ? name : "my file.ts"));
	assert.equal(toolPath(cwd, pathToFileURL(join(cwd, "file #1.ts")).href, "read"), join(cwd, "file #1.ts"));
});

test("only modern edit tries spelling variants; modern reads never vary the working directory", t => {
	const dir = folder(t);
	writeFileSync(join(dir, "it’s.ts"), "");
	assert.equal(toolPath(dir, "it's.ts", "edit"), join(dir, literalPaths ? "it’s.ts" : "it's.ts"));
	const cwd = join(dir, "café");
	mkdirSync(cwd.normalize("NFD"));
	writeFileSync(join(cwd.normalize("NFD"), "main.ts"), "");
	assert.equal(toolPath(cwd, "main.ts", "read"), join(literalPaths ? cwd : cwd.normalize("NFD"), "main.ts"));
});

test("guard checks linked destinations and still judges settings when yolo is on", async t => {
	const cwd = folder(t);
	const env = process.env;
	process.env = { ...env, PI_CODING_AGENT_DIR: join(cwd, "agent") };
	t.after(() => { process.env = env; });
	mkdirSync(process.env.PI_CODING_AGENT_DIR);
	writeFileSync(join(process.env.PI_CODING_AGENT_DIR, "guard.json"), '{"yolo":true}');
	symlinkSync("missing.json", join(process.env.PI_CODING_AGENT_DIR, "models.json"));
	mkdirSync(join(cwd, ".pi/rules"), { recursive: true });
	symlinkSync(".pi/rules", join(cwd, "linked"));
	writeFileSync(join(cwd, ".env"), "");
	symlinkSync(".env", join(cwd, "alias"));
	const { default: guard } = await import("../extensions/guard.ts");
	const hooks = {};
	guard({ on: (name, fn) => hooks[name] = fn, registerCommand() {}, registerToolRenderer() {} });
	const ctx = { cwd, hasUI: false, modelRegistry: { find: () => undefined } };
	const check = (path, toolName = "write") => hooks.tool_call({ toolName, input: { path } }, ctx);
	assert.equal(await check("src/new/file.ts"), undefined);
	assert.equal(await check(".env.example"), undefined);
	assert.equal(await check(".pi/settings.json", "read"), undefined);
	for (const path of [".git/config", ".git/hooks/pre-commit", ".pi/settings.json", "linked/new/rule.md", "agent/guard.json"]) {
		assert.match((await check(path)).reason, /approval/, path);
	}
	assert.match((await check("alias", "read")).reason, /secrets/);
	assert.ok((await check(pathToFileURL(join(cwd, "alias")).href)).block);
});
