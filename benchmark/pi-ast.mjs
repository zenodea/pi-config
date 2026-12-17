// Run with `node benchmark/pi-ast.mjs`. Timed inside a real Pi session using a
// local scripted model. No model/network time in samples, no changes to the repo.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startPi, toolResults } from "../test/harness.mjs";

const timer = `import { appendFileSync } from 'node:fs';
export default function (pi) {
  let start;
  pi.on('tool_execution_start', e => { if (!e.parentToolCallId) start = performance.now(); });
  pi.on('tool_execution_end', e => { if (!e.parentToolCallId) appendFileSync('samples', (performance.now() - start) + '\\n'); });
}`;
const path = "chat.ts";
const source = readFileSync(new URL("../extensions/chat.ts", import.meta.url), "utf8");
const before = "readChat(file(ctx))", after = "updatedChat(file(ctx))";
const query = { path, pattern: "readChat(file($CTX))" };
const rewrite = { ...query, replacement: "updatedChat(file($CTX))" };
const edits = source.split("\n").filter(line => line.includes(before)).map(oldText => ({ oldText, newText: oldText.replaceAll(before, after) }));
assert.ok(edits.length);
const count = 21;
const samples = new Map();
let request;
const pi = await startPi(({ last }) => last.role === "user" ? request : { text: "ok" }, {
	args: ["--approve", "--tools", "grep,read,edit,ast"], files: { [path]: source, "agent/extensions/timer.ts": timer,
		".pi/rules/check.md": '---\nscope: "tool:edit(check.ts)"\nastCondition: "console.log($$$ARGS)"\n---\nUse logging.', "check.ts": "const x = 1;\n", "plain.ts": "const x = 1;\n" },
});
async function measure(label, tool, args) {
	request = { tool, args };
	const [result] = toolResults(await pi.run(label), tool);
	assert.equal(result.isError, false, result.text);
	const elapsed = Number(readFileSync(join(pi.cwd, "samples"), "utf8").trimEnd().split("\n").at(-1));
	if (!samples.has(label)) samples.set(label, []);
	samples.get(label).push(elapsed);
	return result;
}
try {
	for (let n = 0; n <= count; n++) {
		const text = await measure("grep", "grep", { path, pattern: before, literal: true });
		assert.equal(text.text.split(before).length - 1, edits.length);
		const search = await measure("ast", "ast", query);
		assert.equal(search.details.matches, edits.length);
		const preview = await measure("preview", "ast", rewrite);
		const apply = preview.text.match(/apply: (\w+)/)?.[1];
		assert.ok(apply);
		await measure("apply", "ast", { ...rewrite, apply });
		const file = join(pi.cwd, path);
		assert.equal(readFileSync(file, "utf8"), source.replaceAll(before, after));
		writeFileSync(file, source);
		await measure("edit", "edit", { path, edits });
		assert.equal(readFileSync(file, "utf8"), source.replaceAll(before, after));
		writeFileSync(file, source);
		for (const path of ["plain.ts", "check.ts"]) {
			await measure(path, "edit", { path, edits: [{ oldText: "const x = 1;", newText: "const x = 2;" }] });
			writeFileSync(join(pi.cwd, path), "const x = 1;\n");
		}
	}
	console.log(`${Buffer.byteLength(source)} bytes, ${edits.length} calls. Milliseconds per tool incl. preflight; first call, then ${count} warm trials.`);
	for (const [name, [first, ...rest]] of samples) {
		rest.sort((a, b) => a - b);
		console.log(name, { first: first.toFixed(2), median: rest[10].toFixed(2), p95: rest[19].toFixed(2) });
	}
} finally { await pi.close(); }
