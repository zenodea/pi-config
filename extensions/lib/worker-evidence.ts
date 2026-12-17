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
// A pipeline, conditional or wrapper can hide the check's exit status.
const CHECK = /^(?:(?:npm|pnpm|yarn|bun)(?: run)? (?:test|check|lint|typecheck|build)|(?:npx |bunx )?(?:tsc|vitest|jest|eslint|playwright test)|node --test|(?:python3? -m )?pytest|cargo (?:test|check|clippy)|go test|make (?:test|check)|zig build test)(?=\s|$)/;
export function observedCheck(command: unknown, exitCode: unknown, failed = false): Check | undefined {
	if (typeof command !== "string" || /[|;<>`$()#\r\n\\]|\s(?:-[hvV]|--(?:help|version|dry-run|collect-only|list|listTests))\b/.test(command)) return;
	// Don't split quoted arguments into pretend commands. Keep only simple && chains.
	if (command.includes("&") && /['"]/.test(command)) return;
	const parts = command.split("&&").map(s => s.trim());
	if (parts.some(s => s.includes("&"))) return;
	const names = parts.map(s => CHECK.exec(s)?.[0]);
	if (!names.every(Boolean)) return;
	const code = typeof exitCode === "number" && Number.isInteger(exitCode) && !(failed && exitCode === 0) ? exitCode : null;
	return { command: names.join(" && "), exitCode: code, ...(failed && code === null ? { failed: true } : {}) };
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
	if (!base || !head || head === base || !/^[0-9a-f]{40,64}$/.test(base)) return checks.length ? { checks: [...checks] } : undefined;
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
			const check = observedCheck(command, exitCode, failed);
			if (check) appendFileSync(path, `${JSON.stringify(check)}\n`, { mode: 0o600 });
		},
		read() {
			try {
				const [base, ...records] = readFileSync(path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
				const checks = records.map(r => observedCheck(r.command, r.exitCode, r.failed === true)).filter((c): c is Check => !!c);
				return snapshot(cwd, typeof base === "string" ? base : undefined, checks);
			} catch { return undefined; }
		},
		clear() { rmSync(path, { force: true }); },
	};
}
