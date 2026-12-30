import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import type { Worktree } from "./chat.ts";

const gitOut = (dir: string, args: string[], input?: Buffer | string) => execFileSync("git", ["-C", dir, ...args], { input, maxBuffer: 1 << 30, stdio: "pipe" });

/** A path and branch can both be reused while a worker sleeps. */
export function checkoutIdentity(path: string) {
	const stat = lstatSync(path, { bigint: true });
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export function sameCheckout({ root, path, cwd, branch, identity }: Worktree): boolean {
	try {
		if (!path.startsWith(`${root}-wt${sep}`) || realpathSync(path) !== path || (identity && identity !== checkoutIdentity(path))) return false;
		if (cwd !== path && !realpathSync(cwd).startsWith(path + sep)) return false;
		const listed = gitOut(root, ["worktree", "list", "--porcelain", "-z"]).toString().split("\0\0");
		if (!listed.some(record => record.startsWith(`worktree ${path}\0`) && record.split("\0").includes(`branch refs/heads/${branch}`))) return false;
		const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
		return gitOut(cwd, [...common, "--show-toplevel"]).toString() === `${gitOut(root, common)}${path}\n`;
	} catch { return false; }
}

export function uncommitted(dir: string): Record<string, string> {
	const entries = gitOut(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"])
		.toString("utf8")
		.split("\0")
		.filter(Boolean);
	// copyChanges never stages anything. Hashing just the files would miss edits in the index.
	if (entries.some((entry) => !/^( [MD]|\?\?) /.test(entry) || entry.includes("\n"))) throw new Error("Unexpected changes in worker checkout");
	const changes = new Map<string, string>();
	const files: string[] = [];
	for (const entry of entries) {
		const name = entry.slice(3);
		if (entry.startsWith(" D ")) { changes.set(name, ""); continue; }
		const path = join(dir, name);
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) changes.set(name, `link:${readlinkSync(path)}`);
		else if (stat.isFile()) {
			changes.set(name, stat.mode & 0o100 ? "x:" : "");
			files.push(name);
		} else throw new Error("Unexpected file type in worker checkout");
	}
	if (files.length) {
		const hashes = gitOut(dir, ["hash-object", "--stdin-paths"], files.join("\n")).toString("utf8").trim().split("\n");
		if (hashes.length !== files.length) throw new Error("Incomplete worker checkout hashes");
		files.forEach((name, i) => changes.set(name, changes.get(name)! + hashes[i]!));
	}
	return Object.fromEntries(changes);
}

export function copyChanges(root: string, path: string): Record<string, string> | string {
	try {
		const diff = gitOut(root, ["diff", "--binary", "--ignore-submodules", "HEAD"]);
		if (diff.length) gitOut(path, ["apply", "--binary", "--whitespace=nowarn"], diff);
		const untracked = gitOut(root, ["ls-files", "--others", "--exclude-standard", "-z"])
			.toString("utf8")
			.split("\0")
			.filter((one) => one && !one.endsWith("/"));
		for (const one of untracked) {
			mkdirSync(dirname(join(path, one)), { recursive: true });
			// Rewriting a relative symlink to an absolute one would point the worker back into the parent.
			cpSync(join(root, one), join(path, one), { verbatimSymlinks: true, force: false, errorOnExist: true });
		}
		return uncommitted(path);
	} catch (error) {
		return error instanceof Error ? error.message.split("\n")[0]! : String(error);
	}
}

export function onlyCopied(worktree: Worktree): boolean {
	const copied = worktree.copied;
	if (!copied) return false;
	try {
		return Object.entries(uncommitted(worktree.path)).every(([one, hash]) => copied[one] === hash);
	} catch {
		return false;
	}
}
