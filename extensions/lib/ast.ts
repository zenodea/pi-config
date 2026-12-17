// The CLI owns parsing and matching, never file access or writes. It sees only stdin.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

// ast-grep 0.51.4 crates/language/src/registry.rs, plus the root syntax kind for
// checking proposed files (missing delimiters can be zero-width nodes, not ERROR).
const languages = [
	["Bash", "program", "bash bats cgi command env fcgi ksh sh tmux tool zsh"],
	["C", "translation_unit", "c h"],
	["Cpp", "translation_unit", "cc hpp cpp c++ hh cxx cu ino"],
	["CSharp", "compilation_unit", "cs"],
	["Css", "stylesheet", "css scss"],
	["Dart", "source_file", "dart"],
	["Elixir", "source", "ex exs"],
	["Go", "source_file", "go"],
	["Haskell", "haskell", "hs"],
	["Hcl", "config_file", "hcl nomad tf tfvars workflow"],
	["Html", "document", "html htm xhtml"],
	["Java", "program", "java"],
	["JavaScript", "program", "cjs js mjs jsx"],
	["Json", "document", "json"],
	["Kotlin", "source_file", "kt ktm kts"],
	["Lua", "chunk", "lua"],
	["Markdown", "document", "markdown md"],
	["Nix", "source_code", "nix"],
	["Php", "program", "php"],
	["Python", "module", "py py3 pyi bzl bazel"],
	["Ruby", "program", "rb rbw gemspec"],
	["Rust", "source_file", "rs"],
	["Scala", "compilation_unit", "scala sc sbt"],
	["Solidity", "source_file", "sol"],
	["Swift", "source_file", "swift"],
	["Tsx", "program", "tsx"],
	["TypeScript", "program", "ts cts mts"],
	["Yaml", "stream", "yaml yml"],
	["Zig", "source_file", "zig"],
] as const;
const suffixes = new Map(languages.flatMap(([name, root, extensions]) => extensions.split(" ").map(ext => [ext, { name, root }] as const)));
export const astLanguage = (path: string) => suffixes.get(extname(path).slice(1).toLowerCase());

let binary: { path: string; hash: string } | undefined;
let verified: { stamp: string; ready: Promise<string> } | undefined;
function platformBinary() {
	// Resolve the installed extension symlink, never a project dependency or PATH entry.
	const dir = resolve(dirname(realpathSync(new URL(import.meta.url))), "../../vendor/ast-grep-cli");
	if (process.platform === "darwin" && process.arch === "arm64") {
		return { path: resolve(dir, "ast-grep.darwin-arm64"), hash: "273448fb8a2e3d1df8c41e91be5906ae3613b57fb4eaf010cd387c2c7935cf56" };
	}
	if (process.platform === "linux" && process.arch === "x64") {
		return { path: resolve(dir, "ast-grep.linux-x64-gnu"), hash: "5ceda19837666c23f196d802402e17d13ce5b1bc9af3a9fb0d6e5cb8f96568b4" };
	}
	throw new Error("Bundled ast-grep requires Linux x64 glibc 2.34+ or macOS arm64.");
}

async function verify(path: string, hash: string) {
	const digest = createHash("sha256");
	for await (const chunk of createReadStream(path, { highWaterMark: 256 * 1024 })) digest.update(chunk);
	if (digest.digest("hex") !== hash) throw new Error("Bundled ast-grep failed its integrity check.");
	return path;
}

function executable() {
	const { path, hash } = binary ??= platformBinary();
	const stat = lstatSync(path, { bigint: true });
	if (!stat.isFile()) throw new Error("Expected a regular ast-grep executable.");
	const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}`;
	if (verified?.stamp !== stamp) verified = { stamp, ready: verify(path, hash) };
	return verified.ready;
}

async function run(input: string, args: string[], signal?: AbortSignal) {
	signal?.throwIfAborted();
	const path = await executable();
	signal?.throwIfAborted();
	return new Promise<string>((resolve, reject) => {
		// No shell, project config, dynamic parsers, inherited loader paths or on-disk source.
		const child = execFile(path, [...args, "--stdin", "--config=/dev/null", "--custom-languages=ignore"], {
			cwd: "/", env: {}, signal, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024, encoding: "utf8",
		}, (error, stdout, stderr) => {
			if (signal?.aborted) return reject(signal.reason);
			// `run` exits 1 for no matches. A malformed pattern can exit 0 with a warning.
			if (stderr.trim() || (error && error.code !== 1)) {
				return reject(new Error(stderr.trim().slice(0, 1200) || `ast-grep failed (${error?.signal ?? error?.code}).`));
			}
			resolve(stdout.trim());
		});
		// An invalid pattern can exit before it has read all the input.
		child.stdin?.on("error", err => { if ((err as NodeJS.ErrnoException).code !== "EPIPE") reject(err); }).end(input);
	});
}

function query(language: string, pattern: string) {
	if (!pattern.trim() || pattern.length > 1024) throw new Error("Expected an ast-grep pattern of up to 1024 characters.");
	// Without a line terminator the Markdown parser can reduce "# Title" to
	// just the marker, matching every heading at that level.
	if (language === "Markdown" && !pattern.endsWith("\n")) pattern += "\n";
	return ["run", `--lang=${language}`, `--pattern=${pattern}`];
}

export async function matchesAst(path: string, source: string, pattern: string, signal?: AbortSignal): Promise<boolean> {
	const lang = astLanguage(path);
	if (!lang || !source.trim()) return false;
	return !!await run(source, [...query(lang.name, pattern), "--files-with-matches"], signal);
}

// Some grammars represent legitimate empty contents with zero-width nodes too.
const emptyContent: Record<string, string> = { Html: "raw_text", Go: "raw_string_literal_content", Bash: "heredoc_body" };

type Range = { start: number; end: number };
interface Match {
	text: string;
	range: { byteOffset: Range; start: { line: number; column: number } };
	replacement?: string;
	replacementOffsets?: Range;
	metaVariables?: { single: Record<string, unknown>; multi: Record<string, unknown> };
}

export async function findAst(path: string, source: string, pattern: string, replacement?: string, signal?: AbortSignal) {
	const lang = astLanguage(path);
	if (!lang) throw new Error("No bundled ast-grep language for this file extension.");
	const args = [...query(lang.name, pattern), "--json=stream"];
	if (replacement !== undefined) args.push(`--rewrite=${replacement}`);
	const rows = await run(source, args, signal);
	if (!rows) return [];
	const lines = rows.split("\n");
	if (lines.length > 100) throw new Error("More than 100 matches. Narrow the ast pattern.");
	const bytes = Buffer.from(source);
	let previousEnd = 0;
	let insertedBytes = 0;
	const matches = lines.map(line => {
		const match: Match = JSON.parse(line);
		const { text, range, replacementOffsets, metaVariables } = match;
		let inserted = match.replacement;
		const offsets = replacementOffsets ?? range.byteOffset;
		if (bytes.toString("utf8", offsets.start, offsets.end) !== text) throw new Error("Unexpected ast-grep range. Narrow the pattern.");
		// JSON offsets are UTF-8 byte counts. Pi edits slice JS strings (UTF-16).
		const start = bytes.toString("utf8", 0, offsets.start).length;
		const end = start + text.length;
		if (replacement !== undefined) {
			if (inserted === undefined) throw new Error("ast-grep did not produce a replacement.");
			if (lang.name === "Markdown" && !pattern.endsWith("\n") && text.endsWith("\n") && inserted && !inserted.endsWith("\n")) inserted += "\n";
			if (start < previousEnd) throw new Error("Overlapping ast matches. Narrow the pattern before replacing.");
			previousEnd = end;
			// The CLI silently expands unbound captures to empty text. Never apply that.
			for (const variable of replacement.matchAll(/(\${1,3})([A-Z_][A-Z_0-9]*)/g)) {
				const captures = variable[1] === "$$$" ? metaVariables?.multi : metaVariables?.single;
				if (!captures || !Object.hasOwn(captures, variable[2]!)) throw new Error(`Unbound replacement variable ${variable[0]}.`);
			}
			insertedBytes += Buffer.byteLength(inserted);
			if (insertedBytes > 50 * 1024) throw new Error("ast replacements exceed 50 KiB. Narrow the pattern.");
		}
		return { start, end, line: range.start.line + 1, column: range.start.column + 1, text, inserted };
	});
	if (replacement !== undefined) {
		let result = source;
		for (const { start, end, inserted } of matches.toReversed()) result = result.slice(0, start) + inserted + result.slice(end);
		const empty = emptyContent[lang.name];
		const missing = { regex: "^$", stopBy: "end", ...(empty ? { not: { kind: empty } } : {}) };
		const rule = { any: [{ kind: "ERROR" }, { kind: lang.root, has: missing }] };
		const syntax = { id: "syntax", language: lang.name, rule };
		if (await run(result, ["scan", "--inline-rules", JSON.stringify(syntax), "--files-with-matches"], signal)) {
			throw new Error("Syntax error in the proposed file. Check the source and replacement.");
		}
	}
	return matches;
}
