// worktree-clean - deletes the checkouts that closed subagents left behind, once they are old.
//
//   node worktree-clean.ts AGENT_DIR [--dry-run]
//
// A worker that closes by itself leaves its git worktree, so nothing is stranded. subagent.ts runs
// this once a day, in a process of its own, to take away the ones where nothing would be lost. A
// checkout goes only when all of this holds:
//
//   - a chat in AGENT_DIR says a subagent was given it, and git lists it in that repository's -wt folder
//   - no subagent in it still has a tab, and no process has it as its working folder
//   - nothing happened in it for a week
//   - its last commit is on a branch
//   - Pi created the checkout and its identity, branch and index are unchanged
//   - no uncommitted or ignored files are present, even inherited copies
//
// Branches are never deleted. Prints one JSON line: what was removed, and what was kept and why.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Worktree } from "./chat.ts";
import { onlyCopied, sameCheckout, uncommitted } from "./worktree.ts";

export const OLD_MS = 7 * 24 * 60 * 60_000;
/** The exit code of a rex command whose target does not exist. */
const REX_MISSING = 3;

const exec = promisify(execFile);
const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
const gitOk = (dir: string, ...args: string[]): boolean => {
	try {
		git(dir, ...args);
		return true;
	} catch {
		return false;
	}
};

export interface Left {
	worktree: Worktree;
	/** When a subagent was last known to be in it. */
	at: number;
	/** The tabs of subagents that were never said to be gone. */
	blocks: string[];
}

/** Every worktree the chats say a subagent was given. */
export function given(agentDir: string): Left[] {
	const found = new Map<string, Left>();
	const chats = join(agentDir, "chats");
	if (!existsSync(chats)) return [];
	for (const file of readdirSync(chats, { recursive: true, encoding: "utf8" })) {
		if (!file.endsWith(".jsonl")) continue;
		const open = new Map<string, { path?: string; block: string }>();
		for (const line of readFileSync(join(chats, file), "utf8").split("\n")) {
			let event: { type?: string; name?: string; at?: number; block?: string; worktree?: Worktree; resumable?: boolean };
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (!event?.name) continue;
			if (event.type === "agent") {
				const tree = event.worktree;
				open.set(event.name, { path: tree?.path, block: event.block ?? "" });
				if (tree?.path && tree.root) {
					const before = found.get(tree.path);
					// A later worker given the same checkout got no copies of its own.
					found.set(tree.path, { worktree: { ...tree, copied: tree.copied ?? before?.worktree.copied }, at: Math.max(event.at ?? 0, before?.at ?? 0), blocks: before?.blocks ?? [] });
				}
			} else if (event.type === "gone") {
				const left = found.get(open.get(event.name)?.path ?? "");
				if (left) left.at = Math.max(left.at, event.at ?? 0);
				if (!event.resumable) open.delete(event.name);
			}
		}
		for (const { path, block } of open.values()) found.get(path ?? "")?.blocks.push(block);
	}
	return [...found.values()];
}

/** Whether Rex still has the tab. When Rex does not answer, it counts as open. */
async function tabOpen(block: string): Promise<boolean> {
	if (!block) return false;
	// Background Pi workers keep their checkout while asleep; only a gone event releases it.
	if (block.startsWith("pi:")) return true;
	try {
		await exec("rex", ["block", "inspect", "-s", block, block], { timeout: 15_000, maxBuffer: 1 << 26 });
		return true;
	} catch (error) {
		return (error as { code?: unknown }).code !== REX_MISSING;
	}
}

/** Working folders of the processes I may look at. Undefined where the system does not list them. */
function workingFolders(): string[] | undefined {
	if (!existsSync("/proc/self/cwd")) return undefined;
	return readdirSync("/proc").flatMap((pid) => {
		if (!/^\d+$/.test(pid)) return [];
		try {
			return [readlinkSync(`/proc/${pid}/cwd`)];
		} catch {
			return [];
		}
	});
}

const same = (a: string, b: string): boolean => {
	try {
		const [one, other] = [lstatSync(a), lstatSync(b)];
		return one.isFile() && other.isFile() && one.size === other.size && readFileSync(a).equals(readFileSync(b));
	} catch {
		return false;
	}
};

/** Why this checkout must stay, or undefined when nothing would be lost with it. */
export function reasonToKeep({ worktree, at }: Left, now: number, folders: string[] | undefined): string | undefined {
	const { path, root } = worktree;
	if (!path.startsWith(`${root}-wt${sep}`)) return "not in the repository's -wt folder";
	if (!git(root, "worktree", "list", "--porcelain").split("\n").includes(`worktree ${path}`)) return "git does not list it";
	if (!folders) return "cannot see which processes use it";
	const real = realpathSync(path);
	if (folders.some((folder) => folder === real || folder.startsWith(real + sep))) return "a process is working in it";
	const gitDir = resolve(path, git(path, "rev-parse", "--git-dir").trim());
	const touched = [join(gitDir, "HEAD"), join(gitDir, "logs", "HEAD")].filter(existsSync).map((file) => statSync(file).mtimeMs);
	if (now - Math.max(at, ...touched) < OLD_MS) return "used in the last 7 days";
	if (existsSync(join(gitDir, "locked"))) return "locked";
	if (!git(root, "for-each-ref", "--contains", git(path, "rev-parse", "HEAD").trim(), "--count=1", "refs/heads").trim()) return "its last commit is on no branch";
	if (!worktree.created || !worktree.identity) return "no record of creating this checkout";
	return filesToKeep(worktree);
}

/** Manual close must not discard the only copy either, even when it was inherited. */
export function filesToKeep(worktree: Worktree): string | undefined {
	const { path, root } = worktree;
	if (!sameCheckout(worktree)) return "the original checkout or branch changed";
	// -v lowercases assume-unchanged entries; S means skip-worktree. In
	// both cases even unforced git worktree remove can erase edited bytes.
	if (git(path, "ls-files", "-v", "-z").split("\0").some(line => line && !line.startsWith("H "))) return "its index can hide changes";
	if (git(path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none").trim()) {
		if (!onlyCopied(worktree)) return "it has uncommitted changes";
		for (const [name, hash] of Object.entries(uncommitted(path))) {
			// "" is a file that was deleted: nothing to lose.
			if (hash && !same(join(path, name), join(root, name)) && !committed(root, name, hash.replace(/^x:/, ""))) return `it has the last copy of ${name}`;
		}
		// Removing an inherited copy requires --force, which would also discard
		// any edits made between this check and the actual removal.
		return "it still has uncommitted copies from the parent";
	}
	for (const line of git(path, "status", "--porcelain", "--ignored", "--untracked-files=all", "-z").split("\0")) {
		if (line.startsWith("!! ")) return `git ignores ${line.slice(3)}`;
	}
	return undefined;
}

/** Whether a commit on some branch has this version of the file. One only in git's object store may be pruned. */
function committed(root: string, name: string, hash: string): boolean {
	return /^[0-9a-f]{40,64}$/.test(hash) && git(root, "log", "--all", "--format=%H", "--max-count=1", `--find-object=${hash}`, "--", name).trim() !== "";
}

export async function clean(agentDir: string, { dry = false, now = Date.now() } = {}): Promise<{ removed: string[]; kept: { path: string; why: string }[] }> {
	const removed: string[] = [];
	const kept: { path: string; why: string }[] = [];
	for (const left of given(agentDir)) {
		const { path, root } = left.worktree;
		if (!existsSync(path) || !existsSync(root)) continue;
		let why: string | undefined;
		try {
			const open = await Promise.all(left.blocks.map(tabOpen));
			// The folders are read for each one: an agent may start in it while the others are looked at.
			why = open.includes(true) ? "its subagent still has a tab" : reasonToKeep(left, now, workingFolders());
			if (!why && !dry) {
				if (!sameCheckout(left.worktree) || !gitOk(root, "worktree", "remove", path)) why = "git would not remove it";
				else {
					try {
						rmdirSync(dirname(path));
					} catch {
						// Others are still in it.
					}
				}
			}
		} catch (error) {
			why = `could not check it: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;
		}
		if (why) kept.push({ path, why });
		else removed.push(path);
	}
	return { removed, kept };
}

/** Once a day for all sessions together. The folder is made by one of them only. */
export function due(agentDir: string, now = Date.now()): boolean {
	const day = new Date(now).toISOString().slice(0, 10);
	const stamps = join(agentDir, "worktree-clean");
	mkdirSync(stamps, { recursive: true });
	try {
		mkdirSync(join(stamps, day));
	} catch {
		return false;
	}
	for (const old of readdirSync(stamps)) if (/^\d{4}-\d\d-\d\d$/.test(old) && old < day) rmdirSync(join(stamps, old));
	return true;
}

async function main(): Promise<void> {
	const [agentDir, flag] = process.argv.slice(2);
	if (!agentDir) throw new Error("Name the agent folder.");
	const dry = flag === "--dry-run";
	const result = await clean(agentDir, { dry });
	if (!dry) {
		mkdirSync(join(agentDir, "worktree-clean"), { recursive: true });
		writeFileSync(join(agentDir, "worktree-clean", "last.json"), `${JSON.stringify({ at: new Date().toISOString(), ...result }, null, 2)}\n`);
	}
	console.log(JSON.stringify(result));
}

// Run as a command, not when subagent.ts imports it.
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
