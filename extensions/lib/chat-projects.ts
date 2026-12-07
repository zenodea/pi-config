import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export interface Project {
	id: string;
	title: string;
	/** Passed unchanged to chatFile and to child sessions. */
	key: string;
}

export const projectId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const validTitle = (title: string) => !!title.trim() && title.length <= 120 && !/[\p{Cc}\u2028\u2029]/u.test(title);

/** The old encoding is ambiguous; keep it only to open existing histories in place. */
export function legacyChatFile(dir: string, cwd: string): string {
	return join(dir, "chats", `--${cwd.replace(/^\//, "").replace(/[/\\:]/g, "-")}--.jsonl`);
}

function registry(dir: string, cwd: string): string {
	let canonical = resolve(cwd);
	try { canonical = realpathSync.native(canonical); } catch (error) { if (!missing(error)) throw error; }
	return join(dir, "chats", "projects", "folders", createHash("sha256").update(canonical).digest("hex"));
}

function named(id: string, title: string): Project {
	return { id, title, key: `project:${id}` };
}

export function createProject(dir: string, cwd: string, title: string): Project {
	if (typeof title !== "string" || !validTitle(title)) throw new Error("Use a project title of 1–120 characters on one line.");
	const root = registry(dir, cwd), id = randomUUID();
	mkdirSync(root, { recursive: true });
	// Publish one immutable record; concurrent creators never edit a shared index.
	const tmp = join(root, `.${id}.tmp`);
	writeFileSync(tmp, title.trim(), { flag: "wx", mode: 0o600 });
	renameSync(tmp, join(root, id));
	return named(id, title.trim());
}

export function projects(dir: string, cwd: string): Project[] {
	const root = registry(dir, cwd), found: Project[] = [];
	try {
		for (const file of readdirSync(root, { withFileTypes: true })) {
			if (!file.isFile() || !projectId.test(file.name)) continue;
			const title = readFileSync(join(root, file.name), "utf8");
			if (validTitle(title)) found.push(named(file.name, title));
		}
	} catch (error) { if (!missing(error)) throw error; }
	found.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
	if (lstatSync(legacyChatFile(dir, cwd), { throwIfNoEntry: false })?.isFile()) {
		found.unshift({ id: "folder", title: basename(cwd) || cwd, key: cwd });
	}
	return found;
}

export function lookupProject(dir: string, cwd: string, id: string): Project {
	const project = projects(dir, cwd).find(p => p.id === id);
	if (!project) throw new Error("No such project in this folder.");
	return project;
}
