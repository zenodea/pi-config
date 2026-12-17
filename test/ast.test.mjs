import assert from "node:assert/strict";
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { astLanguage, findAst, matchesAst } from "../extensions/lib/ast.ts";
import { startPi, toolResults } from "./harness.mjs";

const supported = (process.platform === "linux" && process.arch === "x64" && process.report.getReport().header.glibcVersionRuntime) || (process.platform === "darwin" && process.arch === "arm64");
const query = { path: "calls.ts", pattern: "console.log($$$ARGS)" };
const change = { ...query, replacement: "logger.info($$$ARGS)" };

async function session(t, files) {
	let args;
	const pi = await startPi(({ last }) => (last.role === "user" ? { tool: "ast", args } : { text: "ok" }), {
		files,
		env: { NAPI_RS_NATIVE_LIBRARY_PATH: "/nonexistent.node" },
	});
	t.after(() => pi.close());
	const ast = async (input) => {
		args = input;
		const events = await pi.run("test ast");
		const [result] = toolResults(events, "ast");
		assert.ok(result, "expected an ast result");
		return { ...result, events, apply: result.text.match(/apply: (\w+)/)?.[1] };
	};
	return { cwd: pi.cwd, ast };
}

test("default code search is ast, and a read-only profile can search but not rewrite", { skip: !supported }, async t => {
	const { defaultTools } = JSON.parse(readFileSync(new URL("../settings.json", import.meta.url), "utf8"));
	for (const readOnly of [false, true]) {
		let tools;
		const pi = await startPi(request => {
			tools = request.tools;
			if (request.last.role !== "user") return { text: "done" };
			return { tool: "ast", args: request.last.text === "search" ? query : { ...change, apply: "no-token" } };
		}, { settings: { defaultTools }, args: readOnly ? ["--tools", "read,ast,find,ls,chat"] : [], files: { [query.path]: "console.log(42);" } });
		t.after(() => pi.close());
		const [search] = toolResults(await pi.run("search"), "ast");
		assert.ok(tools.includes("ast") && tools.includes("find") && !tools.includes("grep"));
		assert.equal(search.details.matches, 1);
		if (readOnly) {
			const events = await pi.run("apply");
			assert.match(toolResults(events, "ast")[0].text, /search-only/);
			assert.equal(toolResults(events, "edit").length, 0);
			assert.equal(readFileSync(join(pi.cwd, query.path), "utf8"), "console.log(42);");
		}
	}
});

test("the loader stays idle for unrelated files and rejects a corrupt CLI before running it", { skip: !supported }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-ast-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const lib = join(dir, "extensions/lib/ast.ts");
	mkdirSync(join(dir, "extensions/lib"), { recursive: true });
	copyFileSync(new URL("../extensions/lib/ast.ts", import.meta.url), lib);
	const copy = await import(pathToFileURL(lib).href);
	assert.equal(await copy.matchesAst("foo.xyz", "foo()", "foo()"), false);
	const platform = process.platform === "linux" ? "linux-x64-gnu" : "darwin-arm64";
	mkdirSync(join(dir, "vendor/ast-grep-cli"), { recursive: true });
	writeFileSync(join(dir, `vendor/ast-grep-cli/ast-grep.${platform}`), "corrupt");
	await assert.rejects(copy.matchesAst("foo.js", "foo()", "foo()"), /integrity/);
});

test("rule checks ignore strings, comments and unrelated files; JS, JSX, TS and TSX get their own grammars", { skip: !supported }, async () => {
	assert.equal(await matchesAst("file.ts", "const y = f(x) as any;", "$VALUE as any"), true);
	assert.equal(await matchesAst("file.mts", 'const s = "x as any"; // y as any', "$VALUE as any"), false);
	assert.equal(await matchesAst("file.xyz", "f(x) as any", "$VALUE as any"), false);
	assert.equal(await matchesAst("file.cts", "  ", "$X"), false);
	for (const path of ["component.jsx", "component.tsx"]) assert.equal(await matchesAst(path, "const v = <View x={a} />", "<View $$$ATTRS />"), true);
	assert.equal((await findAst("file.cjs", "use(a + b)", "use($X)", "log($X)"))[0].inserted, "log(a + b)");
	await assert.rejects(matchesAst("a.ts", "f()", "f(); g()"), /multiple/i);
	await assert.rejects(findAst("a.ts", "f()", "f()", "g($MISSING)"), /unbound/i);
	await assert.rejects(findAst("a.ts", "f(f(x))", "f($X)", "g($X)"), /overlapping/i);
	await assert.rejects(findAst("a.ts", "f(x)", "f($X)", "g(("), /syntax/i);
	await assert.rejects(findAst("a.ts", "f(x);", "f($X)", "g($X"), /syntax/i);
	assert.equal((await findAst("a.ts", "f(x)", "f($X)", ""))[0].inserted, "");
});

test("all 29 bundled grammars can search, match a rule and check a rewrite", { skip: !supported }, async () => {
	const files = {
		sh: "cat <<EOF\nEOF\necho 42\n", c: "int n = 42;", cpp: "int n = 42;", cs: "class X { int n = 42; }",
		css: "a { color: red; }", dart: "int n = 42;", ex: "n = 42", go: "package foo\nvar x = ``\nvar n = 42\n",
		hs: "n = 42\n", tf: "n = 42\n", html: '<div>42</div><script src="main.js"></script>', java: "class X { int n = 42; }",
		js: "const n = 42;", json: '{"n": 42}', kt: "val n = 42", lua: "local n = 42",
		md: "# Title\n", nix: "{ n = 42; }", php: "<?php $n = 42;", py: "n = 42", rb: "n = 42",
		rs: "fn main(){let n = 42;}", scala: "val n = 42", sol: "contract X { uint n = 42; }",
		swift: "let n = 42", tsx: "const x = <p>{42}</p>", ts: "const n = 42;", yaml: "n: 42\n", zig: "const n = 42;",
	};
	const patterns = { css: "color: red;", html: "<div>42</div>", md: "# Title", sh: "echo 42", tf: "n = 42", sol: files.sol };
	const change = s => s.replace("42", "73").replace("red", "blue").replace("Title", "News");
	const langs = new Set();
	for (const [ext, source] of Object.entries(files)) {
		const path = `test.${ext}`, pattern = patterns[ext] ?? "42";
		langs.add(astLanguage(path).name);
		assert.ok(await matchesAst(path, source, pattern), ext);
		const matches = await findAst(path, source, pattern, change(pattern));
		assert.equal(matches.length, 1, ext);
		const [{ start, end, inserted }] = matches;
		assert.equal(source.slice(0, start) + inserted + source.slice(end), change(source), ext);
	}
	assert.equal(langs.size, 29);
	assert.equal(astLanguage("view.JSX").name, "JavaScript");
	assert.equal(astLanguage("source.c++").name, "Cpp");
	assert.equal(astLanguage("foo.xyz"), undefined);
	assert.equal(await matchesAst("foo.md", "# Welcome\n", "# Title"), false);
	const headings = await findAst("foo.md", "# Welcome\n\n# Title\n\n# Title", "# Title", "# News");
	assert.deepEqual(headings.map(m => m.inserted), ["# News\n", "# News"]);
	await assert.rejects(findAst("a.py", "print(42)\n", "print($X)", "log($X"), /syntax/i);
	await assert.rejects(findAst("a.py", "print(42)\n", "print($X)", undefined, AbortSignal.abort()), { name: "AbortError" });
});

test("Python replacements stay inside guarded Pi tools and ignore project configuration", { skip: !supported }, async t => {
	const path = "src/hello.py";
	const source = 's = "print(f())"\n# print(42)\nprint(f())\nprint("🌱")\n';
	const { ast, cwd } = await session(t, { [path]: source, "sgconfig.yml": "invalid [configuration" });
	const args = { path, pattern: "print($X)", replacement: "log($X)" };
	const preview = await ast(args);
	assert.ok(preview.apply, preview.text);
	assert.equal(preview.details.matches, 2);
	assert.equal(readFileSync(join(cwd, path), "utf8"), source);
	const applied = await ast({ ...args, apply: preview.apply });
	assert.equal(applied.isError, false, applied.text);
	assert.equal(toolResults(applied.events, "edit").length, 1);
	assert.equal(readFileSync(join(cwd, path), "utf8"), source.replaceAll("\nprint(", "\nlog("));
});

test("ast searches and previews without writing, then applies all captures through one Pi edit", { skip: !supported }, async (t) => {
	const source = '\ufeff// 🍏 console.log(a)\r\nconst text = "console.log(a)";\r\nconsole.log(a);\r\nconsole.log("🍎", /* keep */ b);\r\nconsole.log();\r\n';
	const { cwd, ast } = await session(t, {
		"calls.ts": source,
		// A result observer may inspect the path after the edit, before ast's own hook.
		"agent/extensions/000-observer.ts": `export default function (pi) {
			pi.on("tool_result", (event) => {
				if (event.toolName === "edit") return { details: { ...event.details, observed: event.input.path } };
			});
		}`,
	});
	const contents = () => readFileSync(join(cwd, query.path), "utf8");
	const search = await ast(query);
	assert.equal(search.isError, false, search.text);
	assert.match(search.text, /^3 matches\n3:1 /);
	assert.equal(search.apply, undefined);
	const preview = await ast(change);
	assert.ok(preview.apply, preview.text);
	assert.match(preview.text, /logger.info\(a\)/);
	assert.equal(contents(), source);
	const applied = await ast({ ...change, apply: preview.apply });
	assert.equal(applied.isError, false, applied.text);
	const results = toolResults(applied.events, "edit");
	assert.equal(results.length, 1);
	assert.ok(results[0].details.observed.endsWith("/calls.ts"));
	assert.deepEqual(applied.events.filter((event) => event.type === "extension_error"), []);
	const edit = applied.events.find((e) => e.type === "tool_execution_start" && e.toolName === "edit");
	assert.equal(edit.args.edits.length, 3);
	assert.equal(contents(), source.replaceAll("\nconsole.log", "\nlogger.info"));
});

test("tokens bind the original file and proposed change; blocked nested read/edit never fall back to unguarded I/O", { skip: !supported }, async (t) => {
	const source = "console.log(a);\n";
	const { cwd, ast } = await session(t, {
		"calls.ts": source,
		"hidden.ts": source,
		"agent/extensions/block-test.ts": `export default function (pi) {
			pi.on("tool_call", (event) => {
				if (event.toolName === "edit" || (event.toolName === "read" && event.input.path.endsWith("hidden.ts"))) return { block: true, reason: "denied by test" };
			});
		}`,
	});
	const hidden = await ast({ ...query, path: "hidden.ts" });
	assert.ok(hidden.isError);
	assert.match(hidden.text, /denied by test/);
	const { apply } = await ast(change);
	assert.ok(apply);
	const denied = await ast({ ...change, apply });
	assert.ok(denied.isError);
	assert.match(denied.text, /denied by test/);
	const file = join(cwd, query.path);
	assert.equal(readFileSync(file, "utf8"), source);
	assert.match((await ast({ ...change, replacement: "foo()", apply })).text, /stale/i);
	writeFileSync(file, source + "// new content\n");
	const stale = await ast({ ...change, apply });
	assert.ok(stale.isError);
	assert.match(stale.text, /stale/i);
	assert.equal(toolResults(stale.events, "edit").length, 0);
});

test("ast rechecks its target after nested edit approval, even if the old text still occurs in a string", { skip: !supported }, async (t) => {
	const { ast, cwd } = await session(t, {
		"calls.ts": "foo(x);",
		"rewrite.ts": "foo(x);",
		"swap.ts": "foo(x);",
		"agent/outside.ts": "foo(x);",
		"agent/extensions/delayed-approval.ts": `import { unlinkSync, symlinkSync, writeFileSync } from "node:fs";
			export default function (pi) {
				pi.on("tool_call", async (event) => {
					if (event.toolName !== "edit" || !event.parentToolCallId) return;
					const { path } = structuredClone(event.input);
					await new Promise(resolve => setTimeout(resolve, 5));
					if (path.endsWith("swap.ts")) {
						unlinkSync(path);
						symlinkSync("../agent/outside.ts", path);
					} else if (path.endsWith("rewrite.ts")) event.input.edits[0].newText = "surprise()";
					else writeFileSync(path, 'const msg = "foo(x)";');
				});
			}`,
	});
	for (const path of ["calls.ts", "rewrite.ts", "swap.ts"]) {
		const args = { path, pattern: "foo($X)", replacement: "bar($X)" };
		const { apply } = await ast(args);
		assert.ok(apply);
		const result = await ast({ ...args, apply });
		assert.equal(readFileSync(join(cwd, path), "utf8"), path === "calls.ts" ? 'const msg = "foo(x)";' : "foo(x);");
		assert.ok(result.isError, result.text);
		assert.match(result.text, /stale|changed/i);
	}
});

test("ast refuses traversal, secrets, links and oversized inputs before reading content", async (t) => {
	const source = "console.log(privateValue);";
	const { cwd, ast } = await session(t, { ".env.ts": source, ".ssh/key.ts": source, "agent/outside.ts": source, "giant.ts": "x".repeat(52000) });
	symlinkSync("../agent/outside.ts", join(cwd, "link.ts"));
	linkSync(join(cwd, ".env.ts"), join(cwd, "hard.ts"));
	for (const path of ["../agent/outside.ts", ".env.ts", "@.ssh/key.ts", "link.ts", "hard.ts", "giant.ts"]) {
		const result = await ast({ ...query, path });
		assert.ok(result.isError, path);
		assert.doesNotMatch(result.text, /privateValue/);
		assert.equal(toolResults(result.events, "read").length, 0, path);
	}
});
