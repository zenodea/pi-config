// Observations, not a verdict. A zero exit is not proof that this is the right test,
// or that the same files were still on disk when the worker finished.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REQUEST_EVIDENCE = "chat:worker-evidence";
export interface Check {
	command: string;
	exitCode: number | null;
	/** A failed tool hook without a usable exit code. */
	failed?: true;
}
export interface WorkerEvidence {
	checks: Check[];
	git?: { base: string; head: string; files?: string[] };
}

// Only record known check names, never arbitrary command arguments, env vars or output.
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])*`;
const ASSIGN = new RegExp(`^\\w+=${VALUE}(?:\\s+|$)`);
const WRAPPER = /^(?:env|time|nice(?:\s+(?:-n\s*-?\d+|-\d+))?|dbus-run-session(?:\s+--)?|timeout(?:\s+-\S+(?:\s+[\d.]+[smhd]?)?)*\s+[\d.]+[smhd]?|uv run(?:\s+(?:--with\s+\S+|--?\w\S*))*)\s+/;
const DISPLAY = new RegExp(String.raw`^xvfb-run\s+(?:-[nefspw]\s+${VALUE}\s+|-${VALUE}\s+)*`);
const ZIG_BUILD = /^zig build(?:\s+(?:-\S*\w\S*|\w+))*?\s+test(?=\s|$)/;
const RUNNER = /^(?:(?:npm|pnpm|yarn|bun)(?: run)? (?:test|check|lint|typecheck|build)(?::[\w:-]+)?|(?:npx |bunx )?(?:tsc|vitest|jest|eslint|playwright test)|node --test|(?:python3? -m )?pytest|cargo (?:test|nextest run|check|clippy)|go (?:test|vet)|make (?:test|check)|zig test|zig build(?: -j\d+)? test)(?=\s|$)/;
const SCRIPT = String.raw`(?:[\w./~-]*/)?(?:tests?/[\w./-]+|test[\w-]*|[\w-]+[-_]test)`;
const TEST_SCRIPT = new RegExp(String.raw`^(?:(?:[\w./~-]*/)?python3?(?:\s+-[bBdEIOPqRsSuVvx]+)*\s+(?:-m unittest|${SCRIPT}\.py)|(?:(?:ba|z)?sh\s+(?:-[aefux]+\s+)*)?${SCRIPT}\.sh)(?=\s|$)`);

function check(stage: string) {
	if (/\s(?:-[hV]|--(?:help|version|dry-run|no-run|collect-only|list|listTests))\b/.test(stage)) return;
	let prefix;
	while ((prefix = ASSIGN.exec(stage) ?? WRAPPER.exec(stage) ?? DISPLAY.exec(stage))) stage = stage.slice(prefix[0].length);
	// Never persist arbitrary -Dkey=value options between `zig build` and its test step.
	const name = (RUNNER.exec(stage) ?? TEST_SCRIPT.exec(stage))?.[0] ?? (ZIG_BUILD.test(stage) ? "zig build test" : undefined);
	if (name && /\s-v(?:\s|$)/.test(stage) && !/pytest|unittest|\.(?:py|sh)$|^(?:cargo|go) /.test(name)) return;
	return name;
}

// A chain joins pipelines with &&. Only follow straight-line commands, not arbitrary shell programs.
type Chain = string[][];
function chains(command: string): Chain[] | undefined {
	const result: Chain[] = [];
	let chain: Chain = [], pipeline: string[] = [];
	let stage = "", quote = "";
	const nested: string[] = [], documents: string[] = [];
	command = command.trim() + "\n";
	for (let i = 0; i < command.length; i++) {
		const c = command[i], next = command[i + 1];
		if (quote !== "'" && c === "`") return;
		if (quote !== "'" && c === "\\") {
			if (i === command.length - 2) return;
			if (!nested.length && next !== "\n") stage += c + next;
			i++;
			continue;
		}
		// Commands inside substitutions don't supply the outer exit status.
		if (quote !== "'" && c === "$" && next === "(") {
			if (!nested.length) stage += "$()";
			nested.push(quote);
			quote = "";
			i++;
			continue;
		}
		if (quote || c === "'" || c === '"') {
			quote = c === quote ? "" : quote || c;
			if (!nested.length) stage += c;
			continue;
		}
		if (nested.length) {
			if (c === "(") nested.push("");
			if (c === ")") quote = nested.pop()!;
			continue;
		}
		if (c === "(" || c === ")" || (/[{}]/.test(c) && !stage.trim()) || (c === "#" && (!stage || /\s$/.test(stage)))) return;
		if (c === "<" && next === "<") {
			const doc = /^<<-?[ \t]*(['"]?)(\w+)\1(?=\s|[;&|])/.exec(command.slice(i));
			if (!doc) return;
			documents.push(doc[2]);
			i += doc[0].length - 1;
			stage += " <<";
			continue;
		}
		if (!"\n;|&".includes(c) || (c === "&" && (stage.endsWith(">") || next === ">"))) {
			stage += c;
			continue;
		}
		if (c === "\n") {
			for (const end of documents) {
				let line;
				do {
					const start = i + 1;
					i = command.indexOf("\n", start);
					if (i < 0) return;
					line = command.slice(start, i).replace(/^\t+/, "");
				} while (line !== end);
			}
			documents.length = 0;
			if (!stage.trim()) continue;
		}
		stage = stage.trim();
		if (!stage || /^(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|function|select|!|exec|eval|trap|return|source|\.)(?:\s|$)/.test(stage)) return;
		pipeline.push(stage);
		stage = "";
		if (c === "|") continue;
		chain.push(pipeline);
		pipeline = [];
		if (c === "&") {
			if (next !== "&") return;
			i++;
			continue;
		}
		result.push(chain);
		chain = [];
	}
	if (!quote && !nested.length && !chain.length && !pipeline.length) return result;
}

function single(chain?: Chain) {
	return chain?.length === 1 && chain[0].length === 1 ? chain[0][0] : "";
}

export function observedChecks(command: unknown, exitCode: unknown, failed = false): Check[] {
	const parts = typeof command === "string" && chains(command);
	if (!parts) return [];
	if (/^exit(?: "?\$\?"?)?$/.test(single(parts.at(-1)))) parts.pop();
	// A single rc=$? followed eventually by exit "$rc" preserves an earlier status.
	const saved = /^exit\s+"?\$(\w+)"?$/.exec(single(parts.at(-1)))?.[1];
	if (saved) parts.pop();
	const stages = parts.flat(2);
	if (stages.some(s => /^exit(?:\s|$)|^set\s+\+/.test(s))) return [];
	let last = parts.length - 1;
	if (saved) {
		last = parts.findIndex(part => single(part) === `${saved}=$?`) - 1;
		const writes = new RegExp(`(?:^|\\s)${saved}\\+?=|^unset\\s+${saved}\\b`, "g");
		if (stages.reduce((n, s) => n + (s.match(writes)?.length ?? 0), 0) !== 1) last = -1;
	}
	const code = typeof exitCode === "number" && Number.isInteger(exitCode) && !(failed && exitCode === 0) ? exitCode : null;
	const checks: Check[] = [];
	let stops = false, pipes = false, first = true;
	for (const [i, chain] of parts.entries()) {
		const names: string[] = [];
		let visible = true, alone = true;
		for (const pipeline of chain) {
			const runners = pipeline.map(check);
			const name = runners.find(Boolean);
			if (name) names.push(name);
			if (!pipes && runners.slice(0, -1).some(Boolean)) visible = false;
			const neutral = pipeline.length === 1 && (/^(?:cd|set|export)(?:\s|$)/.test(pipeline[0]) || ASSIGN.exec(pipeline[0])?.[0] === pipeline[0]);
			if (!neutral && (!name || pipeline.length !== 1)) alone = false;
		}
		if (names.length) {
			// Errexit doesn't stop on a failed left-hand side of &&.
			const pass = visible && (i === last || (stops && chain.length === 1));
			const fail = alone && i === last && (first || !stops);
			const proven = code === 0 ? pass : fail;
			checks.push({ command: names.join(" && "), exitCode: proven ? code : null, ...(failed && code === null ? { failed: true } : {}) });
		}
		first &&= alone && !names.length;
		const setup = single(chain);
		stops ||= /^set\s+-\w*e/.test(setup);
		pipes ||= /^set\s+-\w*o\s+pipefail(?:\s|$)/.test(setup);
	}
	return checks;
}

function git(cwd: string, ...args: string[]): string | undefined {
	try {
		return execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
			cwd, encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"],
		});
	} catch { return undefined; } // Outside Git, on an unborn branch or if Git is unavailable.
}

export function revision(cwd: string): string | undefined {
	return git(cwd, "rev-parse", "--verify", "HEAD")?.trim();
}

export function snapshot(cwd: string, base: string | undefined, checks: Check[]): WorkerEvidence | undefined {
	const head = base && revision(cwd);
	// A reviewer may pass its combined checkout on without making another commit.
	if (!base || !head || (head === base && process.env.PI_CHAT_DISPATCH !== "1") || !/^[0-9a-f]{40,64}$/.test(base)) return checks.length ? { checks: [...checks] } : undefined;
	// A project can be only one folder of a larger checkout. Never collect sibling paths.
	const files = git(cwd, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--relative", "--name-only", "-z", base, head, "--", ".")?.split("\0").filter(Boolean);
	return { checks: [...checks], git: { base, head, files } };
}

export interface WorkerResult {
	outcome?: "succeeded" | "failed";
	result?: string;
	checks?: string;
	open?: string;
	preview?: string;
	observed?: WorkerEvidence;
}

/** Keep the original answer, even when the worker didn't follow the suggested format. */
export function workerResult(text: string, evidence?: WorkerEvidence, outcome?: WorkerResult["outcome"]) {
	const worker: WorkerResult = { observed: evidence, outcome };
	if (!outcome) {
		const declared = /^\W*outcome\W+(succeeded|failed)\b/i.exec(text)?.[1]?.toLowerCase();
		if (declared === "succeeded" || declared === "failed") worker.outcome = declared;
		else if (text.startsWith("Failed:")) worker.outcome = "failed";
	}
	for (const line of text.matchAll(/^[ \t*#-]*(result|checks|open|preview)\**:[* \t]*(.+)$/gim)) {
		const label = line[1]!.toLowerCase() as "result" | "checks" | "open" | "preview";
		worker[label] ??= line[2]!.trim();
	}
	if (!evidence) return { text, worker };
	const { git, checks } = evidence;
	const facts = checks.map(check => `${check.command}: ${check.failed ? "tool failed (exit unknown)" : check.exitCode === null ? "exit unknown" : `exit ${check.exitCode}`}`);
	if (!facts.length) facts.push("no check observed");
	if (git) facts.unshift(`HEAD ${git.base.slice(0, 12)} → ${git.head.slice(0, 12)}${git.files ? ` (${git.files.length} files)` : ""}`);
	return { text: `${text}\n\nObserved this run: ${facts.join("; ")}.`, worker };
}

// A guest's prompt, tool and stop hooks are separate processes. Keep only the baseline
// and normalized command statuses in its private launcher folder, not the transcript.
export function guestRun(state: string, cwd: string) {
	const path = join(state, "checks.jsonl");
	return {
		start() { writeFileSync(path, `${JSON.stringify(revision(cwd) ?? null)}\n`, { mode: 0o600 }); },
		observe(command: unknown, exitCode: unknown, failed: boolean) {
			const checks = observedChecks(command, exitCode, failed);
			if (checks.length) appendFileSync(path, checks.map(check => `${JSON.stringify(check)}\n`).join(""), { mode: 0o600 });
		},
		read() {
			try {
				const [base, ...records] = readFileSync(path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
				const checks = records.flatMap(r => observedChecks(r.command, r.exitCode, r.failed === true));
				return snapshot(cwd, typeof base === "string" ? base : undefined, checks);
			} catch { return undefined; }
		},
		clear() { rmSync(path, { force: true }); },
	};
}
