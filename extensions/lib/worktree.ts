import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Worktree } from "./chat.ts";

const gitOut = (dir: string, args: string[], input?: Buffer | string) => execFileSync("git", ["-C", dir, ...args], { input, maxBuffer: 1 << 30 });

export function uncommitted(dir: string): Record<string, string> {
	const paths = gitOut(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules"])
		.toString("utf8")
		.split("\0")
		.filter(Boolean)
		.map((entry) => entry.slice(3));
	const present = paths.filter((one) => existsSync(join(dir, one)));
	const hashes = present.length ? gitOut(dir, ["hash-object", "--stdin-paths"], present.join("\n")).toString("utf8").trim().split("\n") : [];
	return Object.fromEntries(paths.map((one) => [one, hashes[present.indexOf(one)] ?? ""]));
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
			cpSync(join(root, one), join(path, one));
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
