/**
 * Which files the agent may publish into an artifact: those in the working
 * folder or the system's temporary folders, and nothing that holds secrets or
 * belongs to pi itself (the agent folder has the server's token and the logins).
 *
 * A path is judged by where it really is, after every link is followed, and
 * then read from exactly there without following a link again.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { readRegularAbsolute, StoreError } from "./store.ts";

const LIMIT = 64 * 1024 * 1024;

// The same secrets guard.ts keeps from every tool: .env files (not .env.example), .ssh, .aws, .gnupg.
const SECRET = /(^|[\s'"=:/])(\.env(\.(?!example\b)[\w-]+)*|\.ssh|\.aws|\.gnupg)(?=$|[\s'"/;|&)])/;
export const isSecret = (text: string) => SECRET.test(text);

const isInside = (path: string, root: string) => path === root || path.startsWith(root === "/" ? root : `${root}/`);

function maybeReal(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

export interface Source {
	/** The real path of a source file, once it is known to be allowed. */
	resolve(path: string): string;
	read(path: string): Buffer;
}

/** `root` is what relative paths start from; without it, the working folder. */
export function openSource(cwd: string, agentDir: string, root?: string): Source {
	const home = homedir();
	const expand = (base: string, path: string) => resolve(base, path === "~" ? home : path.startsWith("~/") ? `${home}/${path.slice(2)}` : path);
	const realCwd = realpathSync(cwd);
	const tmp = process.env.TMPDIR;
	const roots = [realCwd, maybeReal("/tmp"), tmp && isAbsolute(tmp) ? maybeReal(tmp) : undefined];
	const agent = maybeReal(agentDir);
	const base = root === undefined ? realCwd : realpathSync(expand(cwd, root));

	const check = (path: string) => {
		if (isSecret(path)) throw new StoreError("ProtectedSourcePath");
		if (agent !== undefined && isInside(path, agent)) throw new StoreError("ProtectedSourcePath");
		if (!roots.some((allowed) => allowed !== undefined && isInside(path, allowed))) throw new StoreError("SourceOutsideWorkingOrTempDirectory");
	};
	check(base);

	const source: Source = {
		resolve(path) {
			const original = expand(base, path);
			// A link named after nothing secret may still point at a secret: both names are checked.
			if (isSecret(original)) throw new StoreError("ProtectedSourcePath");
			const resolved = realpathSync(original);
			check(resolved);
			return resolved;
		},
		read: (path) => readRegularAbsolute(source.resolve(path), LIMIT),
	};
	return source;
}
