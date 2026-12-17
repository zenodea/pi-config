// From the repo root: node benchmark/ast.mjs
// Optional AST_CLI=/path/to/ast-grep and OLD_AST=/old/checkout/extensions/lib/ast.ts (with its vendor/).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const platform = `${process.platform}-${process.arch}${process.platform === "linux" ? "-gnu" : ""}`;
const cli = process.env.AST_CLI || `vendor/ast-grep-cli/ast-grep.${platform}`;
const old = process.env.OLD_AST && await import(pathToFileURL(process.env.OLD_AST));
const files = globSync("extensions/**/*.ts", { exclude: ["**/node_modules/**", "**/vendor/**", "extensions/voice/kit/**"] }).sort();
const runs = 11;
const run = (bin, args) => execFileSync(bin, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
console.log(process.version, platform, run(cli, ["--version"]), run("rg", ["--version"]).split("\n")[0]);
console.log(`Median of ${runs} after one warmup. Same prelisted paths; includes reads, process launch (CLI/rg) and JSON decoding.`);
console.log("rg --no-config --json returns candidate lines; ast-grep --json=compact returns full calls and captures.");

// Compare exact call starts. Both CLIs report byte offsets; the old binding reports UTF-16 indices.
function queries(name, paths, compareModes = false) {
	const pattern = `${name}($$$ARGS)`;
	const regex = `\\b${name.replace(".", "\\s*\\.\\s*")}\\s*\\(`;
	const rg = (...args) => () => run("rg", ["--no-config", "--json", ...args, ...paths]).split("\n").map(JSON.parse)
		.flatMap(({ type, data }) => type === "match" ? data.submatches.map(m => `${data.path.text}:${data.absolute_offset + m.start}`) : []);
	const ast = (...flags) => () => JSON.parse(run(cli, ["run", "-l", "ts", "-p", pattern, "--json=compact", ...flags, ...paths]))
		.map(m => `${m.file}:${m.range.byteOffset.start}`);
	const tools = {
		[`rg -F '${name}('`]: rg("-F", `${name}(`),
		[`rg -U '${regex}'`]: rg("-U", regex),
		[`ast-grep run -l ts -p '${pattern}'`]: ast(),
	};
	if (compareModes) for (const mode of ["ast", "relaxed"]) tools[`  --strictness=${mode}`] = ast(`--strictness=${mode}`);
	if (old) tools["native findAst (warm, serial)"] = () => paths.flatMap(file => {
		const source = readFileSync(file, "utf8");
		return old.findAst(file, source, pattern).map(m => `${file}:${Buffer.byteLength(source.slice(0, m.start))}`);
	});
	return Object.entries(tools);
}

// One candidate per labelled case. Target: direct, non-optional TS calls, including generic calls.
const cases = [
	["ordinary", true, "setTimeout(done, 1);"],
	["space", true, "setTimeout (done, 2);"],
	["multiline", true, "setTimeout\n  (\n    () => done(),\n    3,\n  );"],
	["nested", true, "await new Promise(resolve => setTimeout(resolve, ms()));"],
	["comment gap", true, "setTimeout /* defer */ (done, 4);"],
	["type arguments", true, "setTimeout<[number]>(done, 0, 5);"],
	["string", false, 'const example = "setTimeout(done, 1)";'],
	["template", false, "const script = `setTimeout(done, 1)`;"],
	["comment", false, "// setTimeout(done, 1);"],
	["method", false, "window.setTimeout(done, 1);"],
	["substring", false, "resetTimeout(done, 1);"],
	["declaration", false, "declare function setTimeout(fn: Function, ms: number): number;"],
	["reference", false, "const defer = setTimeout;"],
];
const dir = mkdtempSync(join(tmpdir(), "ast-bench-"));
try {
	const file = join(dir, "cases.ts");
	let source = "";
	const labels = new Map();
	const expected = [];
	for (const [label, positive, code] of cases) {
		const key = `${file}:${Buffer.byteLength(source + code.slice(0, code.indexOf("setTimeout")))}`;
		labels.set(key, label);
		if (positive) expected.push(key);
		source += code + "\n";
	}
	writeFileSync(file, source);
	console.log(`\nDirect setTimeout calls: ${expected.length} positives, ${cases.length - expected.length} negatives`);
	for (const [tool, search] of queries("setTimeout", [file], true)) {
		const hits = search();
		assert.ok(hits.every(key => labels.has(key)), "unlabelled match");
		const missed = expected.filter(key => !hits.includes(key));
		const extra = hits.filter(key => !expected.includes(key));
		console.log(`${tool}: ${missed.length} missed [${missed.map(k => labels.get(k))}], ${extra.length} false positives [${extra.map(k => labels.get(k))}]`);
	}
} finally {
	rmSync(dir, { recursive: true, force: true });
}

for (const paths of [["extensions/guard.ts"], files]) {
	console.log(`\n${paths.length === 1 ? paths[0] : `${paths.length} extension TS files`}, ${paths.reduce((n, f) => n + statSync(f).size, 0)} bytes`);
	for (const name of ["setTimeout", "pi.on"]) {
		const tests = queries(name, paths).map(([tool, search]) => ({ tool, search, hits: search().sort(), times: [] }));
		for (let i = 0; i < runs; i++) for (const { search, hits, times } of tests) {
			const start = performance.now();
			const result = search();
			times.push(performance.now() - start);
			assert.deepEqual(result.sort(), hits);
		}
		for (const { tool, hits, times } of tests) {
			const median = times.sort((a, b) => a - b)[Math.floor(runs / 2)];
			console.log(`${median.toFixed(2)} ms, ${hits.length} hits: ${tool}`);
		}
		const [literal, regex, ast, native] = tests;
		if (native) assert.deepEqual(native.hits, ast.hits);
		for (const text of [literal, regex]) {
			const onlyText = text.hits.filter(key => !ast.hits.includes(key));
			const onlyAst = ast.hits.filter(key => !text.hits.includes(key));
			if (onlyText.length || onlyAst.length) console.log(`${text.tool} only (file:byte): ${onlyText}; AST only: ${onlyAst}`);
		}
	}
}
