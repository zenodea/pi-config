/**
 * The artifact store: the files that pi sessions and the artifact server share.
 *
 *   <agent dir>/artifacts/
 *     server.json            where the running server listens: port, token, pid
 *     server.log             what the server printed
 *     <id>/meta.json         title, kind, pinned, current version, owning session
 *     <id>/versions/<n>/     the files of version n, and version.json (who, when)
 *     <id>/data.json         the page's key/value data
 *     <id>/live.json         the commands and files the page may ask for
 *     <id>/inbox.jsonl       what the person did in the page, for the session
 *     <id>/inbox.cursor      how many inbox lines the session has taken
 *     <id>/chat.jsonl        the conversation shown in the page
 *     <id>/comments.json     comment threads
 *
 * The layout is pi's, so artifacts made there keep working. A version is
 * never changed once published: it is written to a temporary folder and renamed
 * into place, and only then does meta.json name it as current. Every
 * read-modify-write holds one lock; files replaced by a rename are read without it.
 *
 * This file is run by plain node too (the server), so it uses only syntax that
 * type stripping can erase and imports nothing from pi.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
	fstatSync,
	ftruncateSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	watch,
	writeFileSync,
	writeSync,
} from "node:fs";
import { get } from "node:http";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const PRIVATE = 0o600;
const PRIVATE_DIR = 0o700;
const JSON_LIMIT = 16 * 1024 * 1024;
const ASSET_LIMIT = 64 * 1024 * 1024;

export const KINDS = ["html", "document", "slides", "dashboard", "diagram", "canvas", "whiteboard", "graph"] as const;
export type Kind = (typeof KINDS)[number];

export interface Meta {
	id: string;
	title: string;
	description: string | null;
	icon: string | null;
	kind: Kind;
	pinned: boolean;
	createdAt: number;
	updatedAt: number;
	current: number;
	cwd: string;
	session: string | null;
	sessionFile: string | null;
	capabilities: { network: boolean; live: string[] };
}

/** What a page may ask the server for: the output of a command, or a file. */
export type Live = { command: string } | { file: string };
export interface LiveSource {
	name: string;
	source: Live;
}

export interface CreateOptions {
	title: string;
	kind?: Kind;
	cwd: string;
	description?: string | null;
	icon?: string | null;
	pinned?: boolean;
	session?: string | null;
	sessionFile?: string | null;
	network?: boolean;
	live?: LiveSource[];
}

// Only this allowlist travels between devices. Capability grants and session state never do.
export type LibraryCard = Pick<Meta, "title" | "description" | "icon" | "kind" | "pinned" | "createdAt" | "updatedAt">;
export interface LibrarySnapshot { card: LibraryCard; data: Record<string, unknown>; files: VersionFile[] }

export interface VersionFile {
	path: string;
	bytes: Buffer;
}

/** Each field left undefined keeps what the artifact has; null clears a description or icon. */
export interface VersionOptions {
	label?: string | null;
	session?: string | null;
	sessionFile?: string | null;
	/** Publish only if this is still the current version. */
	expectedCurrent?: number;
	title?: string;
	description?: string | null;
	icon?: string | null;
	pinned?: boolean;
	network?: boolean;
	live?: LiveSource[];
}

export type Author = "user" | "agent";
export interface VersionSummary {
	n: number;
	label: string | null;
	at: number;
	author: Author;
}

export type ChatRole = "user" | "assistant" | "status";
export interface ChatLine {
	seq: number;
	at: number;
	role: ChatRole;
	text: string;
	version: number | null;
}

export interface Anchor {
	/** Optional UTF-16 offsets in the selected element's textContent. */
	start?: number;
	end?: number;
	board: string | null;
	selector: string | null;
	quote: string | null;
	x: number | null;
	y: number | null;
}

export type InboxType = "message" | "comment" | "action" | "chat" | "edit" | "focus" | "error";
/** How many reports of page errors one version may send to its session. */
const ERROR_REPORTS = 3;
export interface InboxEntry {
	/** A batch stays with the owner it was sent to, even if another session republishes. */
	recipient?: string;
	type: InboxType;
	text?: string;
	anchor?: string | null;
	data?: unknown;
}
export interface InboxLine {
	recipient?: string;
	seq: number;
	at: number;
	type: InboxType;
	text: string;
	anchor: string | null;
	version: number;
	data: unknown;
}

export interface ServerInfo {
	port: number;
	token: string;
	pid: number;
	startedAt: number;
}

/** An error with a short name, the way pi named them: FileNotFound, InvalidPath, StaleVersion. */
export class StoreError extends Error {
	code: string;
	constructor(code: string) {
		super(code);
		this.name = "StoreError";
		this.code = code;
	}
}

const FS_NAMES: Record<string, string> = { ENOENT: "FileNotFound", ENOTDIR: "NotDir", EISDIR: "IsDir", ELOOP: "SymLinkLoop", EEXIST: "PathAlreadyExists", EACCES: "AccessDenied" };

/** The short name of any error a store operation threw. */
export function errorName(error: unknown): string {
	if (error instanceof StoreError) return error.code;
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	if (typeof code === "string") return FS_NAMES[code] ?? code;
	if (error instanceof SyntaxError) return "SyntaxError";
	return error instanceof Error ? error.message : String(error);
}

export function validateId(id: string): void {
	if (!/^[A-Za-z0-9]{22}$/.test(id)) throw new StoreError("InvalidId");
}

/** A relative path inside a version, exactly as it is stored: refused rather than tidied up. */
export function validatePath(path: string): void {
	if (/[\\:\0]/.test(path)) throw new StoreError("InvalidPath");
	for (const part of path.split("/")) {
		if (part === "" || part === "." || part === "..") throw new StoreError("InvalidPath");
	}
}

/** A path a version may hold: not its own version.json. */
function validateVersionPath(path: string): void {
	validatePath(path);
	if (path.split("/")[0].toLowerCase() === "version.json") throw new StoreError("InvalidPath");
}

function validateName(name: string): void {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
	// A lone surrogate is not text: it does not survive being written as UTF-8.
	if (name.length === 0 || Buffer.from(name).toString() !== name || /[\x00-\x1f\x7f]/.test(name)) throw new StoreError("InvalidName");
}

function randomId(): string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	let id = "";
	while (id.length < 22) {
		for (const byte of randomBytes(32)) {
			// 248 is the largest multiple of 62 a byte holds: above it the letters would not be equally likely.
			if (byte >= 248) continue;
			id += alphabet[byte % alphabet.length];
			if (id.length === 22) break;
		}
	}
	return id;
}

/** Read one regular file; a symbolic link, a folder or a device is refused. */
function readBytes(path: string, limit: number): Buffer {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = fstatSync(fd);
		if (stat.isDirectory()) throw new StoreError("IsDir");
		if (!stat.isFile()) throw new StoreError("InvalidFile");
		if (stat.size > limit) throw new StoreError("StreamTooLong");
		return readFileSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Read the regular file at an absolute path without following a link at any step of it. */
export function readRegularAbsolute(path: string, limit: number): Buffer {
	const parts = path.split("/").filter(Boolean);
	let at = "/";
	for (const part of parts.slice(0, -1)) {
		at = join(at, part);
		if (!lstatSync(at).isDirectory()) throw new StoreError("NotDir");
	}
	const last = parts.at(-1);
	if (last === undefined) throw new StoreError("NotRegularFile");
	const file = join(at, last);
	if (!lstatSync(file).isFile()) throw new StoreError("NotRegularFile");
	return readBytes(file, limit);
}

/** Replace a file in one step, so a reader sees the old content or the new, never half of it. */
function writeAtomic(path: string, bytes: string | Buffer): void {
	const pending = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
	try {
		writeFileSync(pending, bytes, { mode: PRIVATE, flag: "wx" });
		renameSync(pending, path);
	} catch (error) {
		rmSync(pending, { force: true });
		throw error;
	}
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Take a lock, or say that someone else holds it. The lock is a folder: making a folder
 * succeeds or fails as a whole. One older than `staleMs` was left by a process that died.
 */
function tryLock(lock: string, staleMs: number): boolean {
	try {
		mkdirSync(lock, { mode: PRIVATE_DIR });
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		try {
			if (Date.now() - statSync(lock).mtimeMs > staleMs) rmdirSync(lock);
		} catch {
			// Someone else just removed it.
		}
		return false;
	}
}

function unlock(lock: string): void {
	try {
		rmdirSync(lock);
	} catch {
		// It was taken for stale and removed; what was done under it stands.
	}
}

function parseMeta(value: unknown): Meta {
	const meta = value as Record<string, unknown> | null;
	const text = (key: string) => (typeof meta?.[key] === "string" ? (meta[key] as string) : null);
	const kind = text("kind") as Kind | null;
	const id = text("id");
	const title = text("title");
	const cwd = text("cwd");
	if (!meta || id === null || title === null || cwd === null || kind === null || !KINDS.includes(kind)) throw new StoreError("InvalidMeta");
	if (typeof meta.createdAt !== "number" || typeof meta.updatedAt !== "number") throw new StoreError("InvalidMeta");
	const current = meta.current ?? 0;
	if (typeof current !== "number" || !Number.isInteger(current) || current < 0) throw new StoreError("InvalidMeta");
	const capabilities = (meta.capabilities ?? {}) as { network?: unknown; live?: unknown };
	return {
		id,
		title,
		description: text("description"),
		icon: text("icon"),
		kind,
		pinned: meta.pinned === true,
		createdAt: meta.createdAt,
		updatedAt: meta.updatedAt,
		current,
		cwd,
		session: text("session"),
		sessionFile: text("sessionFile"),
		capabilities: {
			network: capabilities.network === true,
			live: Array.isArray(capabilities.live) ? capabilities.live.filter((name): name is string => typeof name === "string") : [],
		},
	};
}

function parseInboxLine(text: string): InboxLine {
	const line = JSON.parse(text) as InboxLine;
	if (typeof line?.seq !== "number" || typeof line.type !== "string") throw new StoreError("InvalidInbox");
	return { seq: line.seq, at: line.at, type: line.type, text: line.text ?? "", anchor: line.anchor ?? null, version: line.version, data: line.data ?? null, ...(line.recipient ? { recipient: line.recipient } : {}) };
}

function parseChatLine(text: string): ChatLine {
	const line = JSON.parse(text) as ChatLine;
	if (typeof line?.seq !== "number") throw new StoreError("InvalidChat");
	return { seq: line.seq, at: line.at, role: line.role, text: line.text, version: line.version ?? null };
}

/** The live sources as live.json holds them, and their names for meta.json. */
function liveObject(sources: LiveSource[]): { object: Record<string, Live>; names: string[] } {
	const object: Record<string, Live> = Object.create(null);
	const names: string[] = [];
	for (const entry of sources) {
		validateName(entry.name);
		if (entry.name in object) throw new StoreError("DuplicateLiveName");
		names.push(entry.name);
		object[entry.name] = "command" in entry.source ? { command: entry.source.command } : { file: entry.source.file };
	}
	return { object, names };
}

/** The address of an artifact on a server, or of the gallery when there is no id. */
export function serverUrl(info: ServerInfo, id?: string): string {
	if (id === undefined) return `http://127.0.0.1:${info.port}/?t=${info.token}`;
	validateId(id);
	return `http://127.0.0.1:${info.port}/a/${id}/?t=${info.token}`;
}

/** A change to a comment thread: a reply, or whether it is resolved. */
export type CommentChange = { reply: { author: Author; text: string } } | { resolved: boolean };

export class Store {
	agentDir: string;

	constructor(agentDir: string) {
		this.agentDir = agentDir;
	}

	/** The store's folder; `make` creates it. */
	root(make = false): string {
		const path = join(this.agentDir, "artifacts");
		if (make) {
			mkdirSync(this.agentDir, { recursive: true });
			if (!existsSync(path)) mkdirSync(path, { mode: PRIVATE_DIR, recursive: true });
		}
		return path;
	}

	private artifact(id: string): string {
		validateId(id);
		const dir = join(this.root(), id);
		if (!lstatSync(dir).isDirectory()) throw new StoreError("NotDir");
		return dir;
	}

	/** All inbox and ownership writes take .write.lockdir in the root. Its removal wakes
	 * every session without a recursive watch over the gallery and its version history. */
	watchInbox(check: () => void): () => void {
		let watcher: ReturnType<typeof watch> | undefined;
		let timer: ReturnType<typeof setTimeout>;
		let stopped = false, queued = false;
		const wake = () => {
			if (stopped || queued) return;
			queued = true;
			clearTimeout(timer);
			timer = setTimeout(scan, 75);
			timer.unref();
		};
		const scan = () => {
			queued = false;
			if (stopped) return;
			if (!watcher) {
				try {
					watcher = watch(this.root(true), { persistent: false }, wake);
					watcher.once("error", () => { watcher?.close(); watcher = undefined; wake(); });
				} catch { /* Unsupported filesystem: keep the original polling cadence. */ }
			}
			// Watch events can be dropped. Reconcile periodically even on a quiet filesystem.
			timer = setTimeout(scan, watcher ? 30_000 : 1_000);
			timer.unref();
			check();
		};
		wake();
		return () => { stopped = true; clearTimeout(timer); watcher?.close(); };
	}

	/** One read-modify-write at a time, across every session and the server. */
	private locked<T>(act: () => T): T {
		// pi locks the file .write.lock; a folder needs a name of its own.
		const lock = join(this.root(true), ".write.lockdir");
		for (let tries = 0; !tryLock(lock, 10_000); tries++) {
			if (tries > 800) throw new StoreError("StoreLocked");
			pause(25);
		}
		try {
			return act();
		} finally {
			unlock(lock);
		}
	}

	private lockedArtifact<T>(id: string, act: (dir: string) => T): T {
		validateId(id);
		return this.locked(() => act(this.artifact(id)));
	}

	private meta(dir: string): Meta {
		return parseMeta(JSON.parse(readBytes(join(dir, "meta.json"), JSON_LIMIT).toString("utf8")));
	}

	private writeJson(path: string, value: unknown): void {
		writeAtomic(path, JSON.stringify(value));
	}

	private versionDir(dir: string, n: number): string {
		const versions = join(dir, "versions");
		if (!lstatSync(versions).isDirectory()) throw new StoreError("NotDir");
		const path = join(versions, String(n));
		if (!lstatSync(path).isDirectory()) throw new StoreError("NotDir");
		return path;
	}

	/** Local reading history is not an edit, a new version, or part of the GitHub snapshot. */
	markOpened(id: string): void {
		writeAtomic(join(this.artifact(id), "opened"), "");
	}

	lastOpened(id: string): number {
		return lstatSync(join(this.artifact(id), "opened"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
	}

	/** Create an artifact with no version yet; publish its files with addVersion. */
	create(options: CreateOptions): string { return this.createAt(options); }

	private createAt(options: CreateOptions, knownId?: string): string {
		if (!isAbsolute(options.cwd)) throw new StoreError("InvalidCwd");
		const live = liveObject(options.live ?? []);
		const base = this.root(true);
		let id: string;
		for (;;) {
			id = knownId ?? randomId();
			try {
				mkdirSync(join(base, id), { mode: PRIVATE_DIR });
				break;
			} catch (error) {
				if (knownId || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		}
		const dir = join(base, id);
		try {
			mkdirSync(join(dir, "versions"), { mode: PRIVATE_DIR });
			this.writeJson(join(dir, "data.json"), {});
			this.writeJson(join(dir, "live.json"), live.object);
			writeFileSync(join(dir, "inbox.jsonl"), "", { mode: PRIVATE, flag: "wx" });
			writeAtomic(join(dir, "inbox.cursor"), "0");
			const at = Date.now();
			const meta: Meta = {
				id,
				title: options.title,
				description: options.description ?? null,
				icon: options.icon ?? null,
				kind: options.kind ?? "html",
				pinned: options.pinned ?? false,
				createdAt: at,
				updatedAt: at,
				current: 0,
				cwd: options.cwd,
				session: options.session ?? null,
				sessionFile: options.sessionFile ?? null,
				capabilities: { network: options.network ?? false, live: live.names },
			};
			this.writeJson(join(dir, "meta.json"), meta);
		} catch (error) {
			rmSync(dir, { recursive: true, force: true });
			throw error;
		}
		return id;
	}

	/** Publish the files as the next version. */
	addVersion(id: string, files: VersionFile[], options: VersionOptions = {}): number {
		validateId(id);
		for (const file of files) validateVersionPath(file.path);
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (options.expectedCurrent !== undefined && options.expectedCurrent !== meta.current) throw new StoreError("StaleVersion");
			return this.publish(dir, meta, options, files);
		});
	}

	/**
	 * Write the next version and make it current. With `snapshot`, it starts as a copy of that
	 * version, less the files being written, and is the person's version rather than the agent's;
	 * with `replaceOnly`, each written file must already be in it.
	 */
	private publish(dir: string, meta: Meta, options: VersionOptions, files: VersionFile[], snapshot?: { n: number; replaceOnly?: boolean }): number {
		const n = meta.current + 1;
		const versions = join(dir, "versions");
		const work = join(versions, `.tmp-${randomId()}`);
		mkdirSync(work, { mode: PRIVATE_DIR });
		try {
			if (snapshot) {
				const found = this.copySnapshot(this.versionDir(dir, snapshot.n), work, files, "");
				if (snapshot.replaceOnly && found !== files.length) throw new StoreError("FileNotFound");
			}
			for (const file of files) {
				const target = join(work, file.path);
				mkdirSync(dirname(target), { recursive: true, mode: PRIVATE_DIR });
				writeFileSync(target, file.bytes, { mode: PRIVATE, flag: "wx" });
			}
			const at = Date.now();
			this.writeJson(join(work, "version.json"), { n, label: options.label ?? null, at, session: options.session ?? null, author: snapshot ? "user" : "agent" });
			// A writer that died between the rename and meta.json left this number unpublished.
			rmSync(join(versions, String(n)), { recursive: true, force: true });
			renameSync(work, join(versions, String(n)));
			try {
				meta.current = n;
				meta.updatedAt = at;
				if (!snapshot) {
					// A new owner brings its own session file; the same owner keeps the one it had.
					const session = options.session ?? null;
					if (options.sessionFile != null || meta.session !== session) meta.sessionFile = options.sessionFile ?? null;
					meta.session = session;
				}
				if (options.title !== undefined) meta.title = options.title;
				if (options.description !== undefined) meta.description = options.description;
				if (options.icon !== undefined) meta.icon = options.icon;
				if (options.pinned !== undefined) meta.pinned = options.pinned;
				if (options.network !== undefined) meta.capabilities.network = options.network;
				if (options.live !== undefined) {
					const live = liveObject(options.live);
					this.writeJson(join(dir, "live.json"), live.object);
					meta.capabilities.live = live.names;
				}
				this.writeJson(join(dir, "meta.json"), meta);
			} catch (error) {
				rmSync(join(versions, String(n)), { recursive: true, force: true });
				throw error;
			}
			return n;
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}

	/** Copy a version's files except those in `skip`; returns how many of the skipped ones it met. */
	private copySnapshot(from: string, to: string, skip: VersionFile[], prefix: string): number {
		let found = 0;
		for (const entry of readdirSync(from, { withFileTypes: true })) {
			if (prefix === "" && entry.name.toLowerCase() === "version.json") continue;
			const path = `${prefix}${entry.name}`;
			if (skip.some((file) => file.path === path)) {
				if (entry.isFile()) found++;
				continue;
			}
			if (entry.isDirectory()) {
				mkdirSync(join(to, entry.name), { mode: PRIVATE_DIR });
				found += this.copySnapshot(join(from, entry.name), join(to, entry.name), skip, `${path}/`);
			} else if (entry.isFile()) {
				writeFileSync(join(to, entry.name), readBytes(join(from, entry.name), ASSET_LIMIT), { mode: PRIVATE, flag: "wx" });
			} else {
				throw new StoreError("InvalidPath");
			}
		}
		return found;
	}

	/** The person replaced one existing file of the current version. */
	editFile(id: string, expected: number | undefined, path: string, bytes: Buffer): number {
		return this.edit(id, expected, [{ path, bytes }], true);
	}

	/** The person saved several related files as one version; some may be new. */
	editFiles(id: string, expected: number | undefined, files: VersionFile[]): number {
		return this.edit(id, expected, files, false);
	}

	private edit(id: string, expected: number | undefined, files: VersionFile[], replaceOnly: boolean): number {
		if (files.length === 0) throw new StoreError("BadRequest");
		files.forEach((file, i) => {
			validateVersionPath(file.path);
			if (files.slice(0, i).some((other) => other.path === file.path)) throw new StoreError("InvalidPath");
		});
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (meta.current === 0) throw new StoreError("FileNotFound");
			if (expected !== undefined && expected !== meta.current) throw new StoreError("StaleVersion");
			const n = this.publish(dir, meta, { label: "Edited in the page" }, files, { n: meta.current, replaceOnly });
			const path = files[0].path;
			// The owning session hears of the edit through the inbox.
			this.appendInboxIn(dir, n, { type: "edit", text: `Edited ${path}${replaceOnly ? "" : " and related files"} in the page`, data: { path, version: n } });
			return n;
		});
	}

	restoreVersion(id: string, n: number, expected: number): number {
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (n === 0 || n > meta.current) throw new StoreError("FileNotFound");
			if (expected !== meta.current) throw new StoreError("StaleVersion");
			return this.publish(dir, meta, { label: `Restored version ${n}` }, [], { n });
		});
	}

	listVersions(id: string): VersionSummary[] {
		const meta = this.readMeta(id);
		const result: VersionSummary[] = [];
		for (let n = 1; n <= meta.current; n++) {
			const version = JSON.parse(this.readFile(id, n, "version.json").toString("utf8"));
			// Versions from before authors were recorded are the agent's.
			result.push({ n: version.n, label: version.label ?? null, at: version.at, author: version.author === "user" ? "user" : "agent" });
		}
		return result;
	}

	readMeta(id: string): Meta {
		return this.meta(this.artifact(id));
	}

	/** Every published artifact: pinned first, then the most recently changed. */
	list(): Meta[] {
		let names: string[];
		try {
			names = readdirSync(this.root());
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}
		const found: Meta[] = [];
		for (const name of names) {
			try {
				const meta = this.readMeta(name);
				if (meta.current > 0 && meta.id === name) found.push(meta);
			} catch {
				// Not an artifact, or one that cannot be read: it is left out.
			}
		}
		return found.sort((a, b) => {
			if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
			if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
			return a.id < b.id ? -1 : 1;
		});
	}

	/** Unlike the gallery, sync must not interpret a damaged/unreadable card as a deletion. */
	libraryStamps(): Map<string, string> {
		const result = new Map<string, string>();
		for (const id of readdirSync(this.root(true)).filter(s => /^[A-Za-z0-9]{22}$/.test(s))) {
			const stamp = this.libraryStamp(id);
			if (stamp) result.set(id, stamp);
		}
		return result;
	}

	private libraryStamp(id: string): string | null {
		if (!existsSync(join(this.root(), id))) return null;
		const meta = this.readMeta(id);
		if (meta.id !== id) throw new StoreError("InvalidMeta");
		if (!meta.current) return null;
		const assets = join(this.versionDir(this.artifact(id), meta.current), "assets");
		return [this.stamp(id, "meta.json"), this.stamp(id, "data.json"), existsSync(assets) ? lstatSync(assets, { bigint:true }).mtimeNs : ""].join("/");
	}

	/** Only an explicit delete may erase remote content. Losing a cache is not a deletion. */
	libraryDeleted(id: string): boolean {
		validateId(id);
		return existsSync(join(this.root(), ".github-deletes", id));
	}

	forgetLibraryDelete(id: string): void {
		validateId(id);
		rmSync(join(this.root(), ".github-deletes", id), { force:true });
	}

	librarySnapshot(id: string, expected: string): LibrarySnapshot {
		return this.lockedArtifact(id, () => {
			if (expected !== this.libraryStamp(id)) throw new StoreError("LibraryChanged");
			const { title, description, icon, kind, pinned, createdAt, updatedAt } = this.readMeta(id);
			return { card: { title, description, icon, kind, pinned, createdAt, updatedAt }, data: this.dataAll(id),
				files: this.versionFiles(id, this.readMeta(id).current).map(path => ({ path, bytes: this.readFile(id, undefined, path) })) };
		});
	}

	/** Compare under the writer lock, not before the network round trip. A newer edit must survive. */
	applyLibrarySnapshot(id: string, expected: string | null, snapshot: LibrarySnapshot | null): string | null {
		validateId(id);
		return this.locked(() => {
			if (expected !== this.libraryStamp(id)) throw new StoreError("LibraryChanged");
			const dir = join(this.root(), id);
			if (!snapshot) {
				if (expected) rmSync(dir, { recursive:true });
				return null;
			}
			const { card, data, files } = snapshot;
			for (const file of files) validateVersionPath(file.path);
			if (!expected) this.createAt({ ...card, cwd: this.agentDir }, id);
			try {
				const meta = this.meta(dir);
				const names = expected ? this.versionFiles(id, meta.current) : [];
				const sameContent = expected && meta.kind === card.kind && files.length === names.length &&
					files.every((file, i) => file.path === names[i] && file.bytes.equals(this.readFile(id, meta.current, file.path))) &&
					JSON.stringify(data) === JSON.stringify(this.dataIn(dir));
				// A rename or pin isn't a new version. Downloaded content cannot inherit local command/file/network grants.
				if (!sameContent) this.publish(dir, meta, { label:"Synced from GitHub", network:false, live:[], session:meta.session ?? undefined }, files);
				Object.assign(meta, card);
				this.writeJson(join(dir, "data.json"), data);
				this.writeJson(join(dir, "meta.json"), meta);
				return this.libraryStamp(id);
			} catch (error) { if (!expected) rmSync(dir, { recursive:true, force:true }); throw error; }
		});
	}

	/** A version's folder; undefined selects the current one. */
	private openVersion(id: string, version: number | undefined): string {
		const dir = this.artifact(id);
		const meta = this.meta(dir);
		const n = version ?? meta.current;
		if (n === 0 || n > meta.current) throw new StoreError("FileNotFound");
		return this.versionDir(dir, n);
	}

	/** The files of a version as the agent published them, without version.json. */
	versionFiles(id: string, n: number): string[] {
		const result: string[] = [];
		const walk = (dir: string, prefix: string) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const path = `${prefix}${entry.name}`;
				if (entry.isDirectory()) walk(join(dir, entry.name), `${path}/`);
				else if (entry.isFile() && path !== "version.json") result.push(path);
			}
		};
		walk(this.openVersion(id, n), "");
		return result.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
	}

	/** One file of a version (undefined: the current one). A symbolic link anywhere on the way is refused. */
	readFile(id: string, version: number | undefined, path: string, limit = ASSET_LIMIT): Buffer {
		validatePath(path);
		let at = this.openVersion(id, version);
		const parts = path.split("/");
		for (const part of parts.slice(0, -1)) {
			at = join(at, part);
			if (!lstatSync(at).isDirectory()) throw new StoreError("NotDir");
		}
		return readBytes(join(at, parts[parts.length - 1]), Math.min(limit, ASSET_LIMIT));
	}

	delete(id: string): void {
		validateId(id);
		this.locked(() => {
			if (existsSync(join(this.agentDir, "artifact-github.json")) || existsSync(join(this.agentDir, "artifact-github-cache"))) {
				const markers = join(this.root(), ".github-deletes");
				mkdirSync(markers, {recursive:true, mode:PRIVATE_DIR});
				writeAtomic(join(markers, id), "");
			}
			rmSync(join(this.root(), id), { recursive: true, force: true });
		});
	}

	setPinned(id: string, pinned: boolean): void {
		this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			meta.pinned = pinned;
			this.writeJson(join(dir, "meta.json"), meta);
		});
	}

	renameArtifact(id: string, rawTitle: string): void {
		const title = rawTitle.replace(/^[ \r\n\t]+|[ \r\n\t]+$/g, "");
		if (Buffer.byteLength(title) > 512) throw new StoreError("InvalidName");
		validateName(title);
		this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			meta.title = title;
			meta.updatedAt = Date.now();
			this.writeJson(join(dir, "meta.json"), meta);
		});
	}

	/** A new artifact from the current files, data and capabilities; not the history or the conversation. */
	duplicate(id: string): string {
		return this.lockedArtifact(id, (old) => {
			const meta = this.meta(old);
			if (meta.current === 0) throw new StoreError("FileNotFound");
			const copyId = this.create({
				title: `${meta.title} copy`,
				cwd: meta.cwd,
				kind: meta.kind,
				description: meta.description,
				icon: meta.icon,
				session: meta.session,
				sessionFile: meta.sessionFile,
				network: meta.capabilities.network,
			});
			const copy = join(this.root(), copyId);
			try {
				const work = join(copy, "versions", "1");
				mkdirSync(work, { mode: PRIVATE_DIR });
				this.copySnapshot(this.versionDir(old, meta.current), work, [], "");
				for (const name of ["live.json", "data.json"]) writeAtomic(join(copy, name), readBytes(join(old, name), JSON_LIMIT));
				const next = this.meta(copy);
				next.capabilities = meta.capabilities;
				next.current = 1;
				this.writeJson(join(work, "version.json"), { n: 1, label: "Duplicated artifact", at: next.createdAt, session: null, author: "user" });
				this.writeJson(join(copy, "meta.json"), next);
			} catch (error) {
				rmSync(copy, { recursive: true, force: true });
				throw error;
			}
			return copyId;
		});
	}

	/**
	 * An image the person dropped into the page. It is named by its content and stored in the
	 * current version, so the next edit that refers to it carries it along.
	 */
	uploadAsset(id: string, expected: number | undefined, extension: string, bytes: Buffer): string {
		if (!["png", "jpg", "gif", "webp", "avif"].includes(extension) || bytes.length === 0) throw new StoreError("BadRequest");
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (meta.current === 0) throw new StoreError("FileNotFound");
			if (expected !== undefined && expected !== meta.current) throw new StoreError("StaleVersion");
			const assets = join(this.versionDir(dir, meta.current), "assets");
			if (!existsSync(assets)) mkdirSync(assets, { mode: PRIVATE_DIR });
			if (!lstatSync(assets).isDirectory()) throw new StoreError("NotDir");
			const name = `${createHash("sha256").update(bytes).digest("hex")}.${extension}`;
			writeAtomic(join(assets, name), bytes);
			return `assets/${name}`;
		});
	}

	/** The live source of that name, if the artifact declares it. */
	readLive(id: string, name: string): Live | null {
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (!meta.capabilities.live.includes(name)) return null;
			const values = JSON.parse(readBytes(join(dir, "live.json"), JSON_LIMIT).toString("utf8"));
			if (typeof values !== "object" || values === null || Array.isArray(values)) throw new StoreError("InvalidLive");
			if (!Object.hasOwn(values, name)) return null;
			const value = values[name];
			if (typeof value !== "object" || value === null || Object.keys(value).length !== 1) throw new StoreError("InvalidLive");
			if (typeof value.command === "string") return { command: value.command };
			if (typeof value.file === "string") return { file: value.file };
			throw new StoreError("InvalidLive");
		});
	}

	private dataIn(dir: string): Record<string, unknown> {
		const value = JSON.parse(readBytes(join(dir, "data.json"), JSON_LIMIT).toString("utf8"));
		if (typeof value !== "object" || value === null || Array.isArray(value)) throw new StoreError("InvalidData");
		return value;
	}

	dataAll(id: string): Record<string, unknown> {
		return this.dataIn(this.artifact(id));
	}

	/** The value under a key; undefined when there is none. */
	dataGet(id: string, key: string): unknown {
		validateName(key);
		const data = this.dataAll(id);
		return Object.hasOwn(data, key) ? data[key] : undefined;
	}

	dataSet(id: string, key: string, value: unknown): void {
		validateName(key);
		this.lockedArtifact(id, (dir) => {
			// JSON.parse makes "__proto__" an ordinary key, and so must this.
			const data = this.dataIn(dir);
			Object.defineProperty(data, key, { value, enumerable: true, writable: true, configurable: true });
			this.writeJson(join(dir, "data.json"), data);
		});
	}

	dataRemove(id: string, key: string): boolean {
		validateName(key);
		return this.lockedArtifact(id, (dir) => {
			const data = this.dataIn(dir);
			if (!Object.hasOwn(data, key)) return false;
			delete data[key];
			this.writeJson(join(dir, "data.json"), data);
			return true;
		});
	}

	/**
	 * Changes whenever the file is replaced: its time and inode together tell two quick
	 * replacements apart. Undefined when the file is not there.
	 */
	stamp(id: string, name: "meta.json" | "data.json" | "chat.jsonl" | "comments.json"): string | undefined {
		try {
			const stat = lstatSync(join(this.artifact(id), name));
			return `${stat.mtimeMs}:${stat.ino}`;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT" && name !== "meta.json" && name !== "data.json") return undefined;
			throw error;
		}
	}

	/** The complete inbox lines after the first `cursor`; a line torn by a crash is not one. */
	private inboxIn(dir: string, cursor: number): InboxLine[] {
		const text = readBytes(join(dir, "inbox.jsonl"), ASSET_LIMIT).toString("utf8");
		const end = text.lastIndexOf("\n");
		if (end === -1) return [];
		return text.slice(0, end).split("\n").slice(cursor).map(parseInboxLine);
	}

	readInbox(id: string): InboxLine[] {
		return this.inboxIn(this.artifact(id), 0);
	}

	inboxSize(id: string): number {
		return lstatSync(join(this.artifact(id), "inbox.jsonl")).size;
	}

	/** Unaddressed lines follow the current owner. Addressed lines wait for their original recipient. */
	takeInbox(id: string, session?: string): InboxLine[] {
		return this.lockedArtifact(id, (dir) => {
			const owner = this.meta(dir).session;
			const cursor = JSON.parse(readBytes(join(dir, "inbox.cursor"), JSON_LIMIT).toString("utf8"));
			if (typeof cursor !== "number") throw new StoreError("InvalidInbox");
			// A takeover can leave holes before the cursor: events the other session has not taken.
			const holes = join(dir, "inbox.pending.json");
			const pending = new Set<number>(existsSync(holes) ? JSON.parse(readBytes(holes, JSON_LIMIT).toString()) : []);
			const start = pending.size ? 0 : cursor;
			const lines = this.inboxIn(dir, start);
			const take: InboxLine[] = [], keep: number[] = [];
			lines.forEach((line, i) => {
				const offset = start + i;
				if (offset < cursor && !pending.has(offset)) return;
				if (session === undefined || (line.recipient ?? owner) === session) take.push(line);
				else keep.push(offset);
			});
			if (!take.length) return [];
			if (keep.length) this.writeJson(holes, keep);
			this.writeJson(join(dir, "inbox.cursor"), start + lines.length);
			if (!keep.length && pending.size) rmSync(holes);
			return take;
		});
	}

	/** Add a line for the owning session. `expected` is the version the page showed; it must exist. */
	appendInbox(id: string, entry: InboxEntry, expected?: number): InboxLine {
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (meta.current === 0) throw new StoreError("FileNotFound");
			if (entry.recipient != null && entry.recipient !== meta.session) throw new StoreError("ChangedOwner");
			if (entry.recipient != null && expected !== meta.current) throw new StoreError("StaleVersion");
			if (expected !== undefined && (expected === 0 || expected > meta.current)) throw new StoreError("FileNotFound");
			return this.appendInboxIn(dir, expected ?? meta.current, entry);
		});
	}

	/**
	 * What went wrong in the current version's page, for the owning session: the errors it has
	 * not been told of yet for this version, in one line. Nothing is added when they are all
	 * known, when the page shows an older version, or after three reports for one version, so a
	 * page that is reloaded, or that fails again and again, does not keep the agent busy.
	 */
	reportErrors(id: string, shown: number, errors: string[]): InboxLine | undefined {
		return this.lockedArtifact(id, (dir) => {
			if (shown !== this.meta(dir).current) return undefined;
			const before = this.inboxIn(dir, 0).filter((line) => line.type === "error" && line.version === shown);
			if (before.length >= ERROR_REPORTS) return undefined;
			const known = new Set(before.flatMap((line) => line.text.split("\n")));
			const fresh = [...new Set(errors)].filter((error) => !known.has(error));
			if (fresh.length === 0) return undefined;
			return this.appendInboxIn(dir, shown, { type: "error", text: fresh.join("\n"), data: { version: shown } });
		});
	}

	private appendInboxIn(dir: string, version: number, entry: InboxEntry): InboxLine {
		const path = join(dir, "inbox.jsonl");
		const bytes = readBytes(path, ASSET_LIMIT);
		const end = bytes.lastIndexOf(0x0a) + 1;
		let seq = 1;
		if (end > 0) {
			const before = bytes.lastIndexOf(0x0a, end - 2) + 1;
			seq = parseInboxLine(bytes.subarray(before, end - 1).toString("utf8")).seq + 1;
		}
		const line: InboxLine = { seq, at: Date.now(), type: entry.type, text: entry.text ?? "", anchor: entry.anchor ?? null, version, data: entry.data ?? null, ...(entry.recipient ? { recipient: entry.recipient } : {}) };
		const record = Buffer.from(`${JSON.stringify(line)}\n`);
		if (end + record.length > ASSET_LIMIT) throw new StoreError("BodyTooLarge");
		const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
		try {
			// A torn last line is cut off before the new one is written.
			if (end !== bytes.length) ftruncateSync(fd, end);
			if (writeSync(fd, record, 0, record.length, end) !== record.length) throw new StoreError("IncompleteWrite");
		} finally {
			closeSync(fd);
		}
		return line;
	}

	/** The complete lines of chat.jsonl, each with its newline. */
	private chatText(dir: string): string {
		let text: string;
		try {
			text = readBytes(join(dir, "chat.jsonl"), JSON_LIMIT).toString("utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
			throw error;
		}
		return text.slice(0, text.lastIndexOf("\n") + 1);
	}

	readChat(id: string): ChatLine[] {
		return this.chatText(this.artifact(id)).split("\n").filter(Boolean).map(parseChatLine);
	}

	private appendChatIn(dir: string, role: ChatRole, text: string, version: number | null): ChatLine {
		const before = this.chatText(dir);
		const last = before.trimEnd().split("\n").at(-1);
		const line: ChatLine = { seq: last ? parseChatLine(last).seq + 1 : 1, at: Date.now(), role, text, version };
		const next = `${before}${JSON.stringify(line)}\n`;
		if (Buffer.byteLength(next) > JSON_LIMIT) throw new StoreError("BodyTooLarge");
		writeAtomic(join(dir, "chat.jsonl"), next);
		return line;
	}

	/** Add a line to the conversation. What the person says also goes to the owning session's inbox. */
	appendChat(id: string, role: ChatRole, text: string, version: number | null): ChatLine {
		return this.lockedArtifact(id, (dir) => {
			const line = this.appendChatIn(dir, role, text, version);
			if (role === "user") this.appendInboxIn(dir, version ?? this.meta(dir).current, { type: "chat", text });
			return line;
		});
	}

	/** What the owning session says or does, for the page. Another session's words are dropped. */
	appendChatFor(id: string, session: string, role: "assistant" | "status", text: string): void {
		this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (meta.session !== session) return;
			this.appendChatIn(dir, role, text, meta.current);
		});
	}

	/** comments.json as it is: { comments: [...] }, with whatever else the page put in a thread. */
	private commentsIn(dir: string): { comments: Record<string, unknown>[] } {
		let doc: unknown;
		try {
			doc = JSON.parse(readBytes(join(dir, "comments.json"), JSON_LIMIT).toString("utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return { comments: [] };
			throw error;
		}
		if (typeof doc !== "object" || doc === null || !Array.isArray((doc as { comments?: unknown }).comments)) throw new StoreError("InvalidComments");
		return doc as { comments: Record<string, unknown>[] };
	}

	readComments(id: string): { comments: Record<string, unknown>[] } {
		return this.commentsIn(this.artifact(id));
	}

	/** The person's comment: a new thread, and a line in the owning session's inbox. */
	addComment(id: string, text: string, anchor: Anchor): Record<string, unknown> {
		return this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			const doc = this.commentsIn(dir);
			const cid = `c${doc.comments.length + 1}`;
			const comment = { id: cid, at: Date.now(), author: "user", text, anchor, resolved: false, replies: [] };
			doc.comments.push(comment);
			this.writeJson(join(dir, "comments.json"), doc);
			this.appendInboxIn(dir, meta.current, { type: "comment", text, anchor: anchor.quote ?? anchor.selector, data: { id: cid } });
			return comment;
		});
	}

	/** Save all threads together. On a retry, finish an interrupted inbox append or return the original receipt. */
	sendCommentBatch(id: string, expectedOwner: string | null, version: number, batchId: string, notes: { text: string; anchor: Anchor }[]): void {
		this.lockedArtifact(id, (dir) => {
			const meta = this.meta(dir);
			if (!meta.session) throw new StoreError("MissingOwner");
			if (meta.session !== expectedOwner) throw new StoreError("ChangedOwner");
			const doc = this.commentsIn(dir);
			let threads = doc.comments.filter((c) => c.batchId === batchId);
			if (threads.length) {
				if (threads.length !== notes.length || threads.some((c, i) => c.owner !== meta.session || c.version !== version || c.text !== notes[i].text || JSON.stringify(c.anchor) !== JSON.stringify(notes[i].anchor))) throw new StoreError("BatchConflict");
				if (this.inboxIn(dir, 0).some((line) => line.recipient === meta.session && (line.data as { batchId?: string } | null)?.batchId === batchId)) return;
				version = threads[0].version as number;
			} else {
				if (version !== meta.current) throw new StoreError("StaleReview");
				threads = notes.map(({ text, anchor }, i) => ({ id: `c${doc.comments.length + i + 1}`, at: Date.now(), author: "user", text, anchor, resolved: false, replies: [], batchId, owner: meta.session, version }));
				doc.comments.push(...threads);
				const bytes = JSON.stringify(doc);
				if (Buffer.byteLength(bytes) > JSON_LIMIT) throw new StoreError("BodyTooLarge");
				writeAtomic(join(dir, "comments.json"), bytes);
			}
			const items = notes.map(({ text, anchor }, i) => {
				const point = anchor.x !== null || anchor.y !== null ? `(${anchor.x ?? "?"}, ${anchor.y ?? "?"})` : "";
				const location = [anchor.board, anchor.selector, anchor.start !== undefined && `chars ${anchor.start}–${anchor.end}`, anchor.quote && JSON.stringify(anchor.quote), point].filter(Boolean).join(" · ") || "page";
				return `- ${threads[i].id} · ${location}: ${text}`;
			});
			this.appendInboxIn(dir, version, { recipient: meta.session, type: "comment", text: `Review of version ${version}:\n${items.join("\n")}`, data: { batchId } });
		});
	}

	/** Reply to a thread or set whether it is resolved; the other threads and fields stay as they are. */
	changeComment(id: string, cid: string, change: CommentChange): void {
		this.lockedArtifact(id, (dir) => {
			const doc = this.commentsIn(dir);
			const thread = doc.comments.find((comment) => comment?.id === cid);
			if (!thread) throw new StoreError("CommentNotFound");
			if ("reply" in change) {
				if (!Array.isArray(thread.replies)) throw new StoreError("InvalidComments");
				thread.replies.push({ at: Date.now(), author: change.reply.author, text: change.reply.text });
			} else {
				thread.resolved = change.resolved;
			}
			this.writeJson(join(dir, "comments.json"), doc);
		});
	}

	/** What server.json says. Whether that server still answers is findServer's question. */
	serverInfo(): ServerInfo | null {
		let info: ServerInfo;
		try {
			info = JSON.parse(readBytes(join(this.root(), "server.json"), JSON_LIMIT).toString("utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
		if (typeof info?.token !== "string" || !/^[0-9a-fA-F]{32}$/.test(info.token)) throw new StoreError("InvalidServerInfo");
		if (!Number.isInteger(info.pid) || info.pid <= 1 || !Number.isInteger(info.port) || info.port <= 0 || info.port > 65535) throw new StoreError("InvalidServerInfo");
		return { port: info.port, token: info.token, pid: info.pid, startedAt: info.startedAt };
	}

	writeServerInfo(info: ServerInfo): void {
		this.writeJson(join(this.root(true), "server.json"), info);
	}

	removeServerInfo(): void {
		rmSync(join(this.root(), "server.json"), { force: true });
	}

	/** The server server.json names, if its process lives and it answers a ping within half a second. */
	async findServer(): Promise<ServerInfo | null> {
		let info: ServerInfo | null;
		try {
			info = this.serverInfo();
		} catch {
			return null;
		}
		if (!info) return null;
		try {
			process.kill(info.pid, 0);
		} catch {
			return null;
		}
		const found = info;
		const answers = await new Promise<boolean>((resolve) => {
			const request = get(
				{ host: "127.0.0.1", port: found.port, path: `/_ping?t=${found.token}`, headers: { connection: "close" }, timeout: 500, agent: false },
				(response) => {
					let body = "";
					response.setEncoding("utf8");
					response.on("data", (chunk: string) => (body += chunk));
					// The name is pi's, so its server and this one can stand in for each other.
					response.on("end", () => resolve(response.statusCode === 200 && body.startsWith("pi-artifacts ")));
					response.on("error", () => resolve(false));
				},
			);
			request.on("timeout", () => request.destroy());
			request.on("error", () => resolve(false));
			const limit = setTimeout(() => request.destroy(), 500);
			request.on("close", () => {
				clearTimeout(limit);
				resolve(false);
			});
		});
		return answers ? found : null;
	}

	/**
	 * The running server, started first if there is none. It is one process for every session:
	 * a detached node that outlives the pi that started it. Starting is serialized, so two
	 * sessions that publish at the same moment get the same server.
	 */
	async ensureServer(): Promise<ServerInfo> {
		const base = this.root(true);
		const lock = join(base, ".start.lockdir");
		// Starting takes up to four seconds; a lock much older than that was left behind.
		for (let tries = 0; !tryLock(lock, 30_000); tries++) {
			if (tries > 1600) throw new StoreError("ArtifactServerDidNotStart");
			await sleep(25);
		}
		try {
			const running = await this.findServer();
			if (running) return running;
			this.launch(base);
			const start = Date.now();
			while (Date.now() - start < 4000) {
				const info = await this.findServer();
				if (info) return info;
				await sleep(40);
			}
			throw new StoreError("ArtifactServerDidNotStart");
		} finally {
			unlock(lock);
		}
	}

	/** End the running server, if one answers, and wait until its process is gone. */
	async stopServer(): Promise<void> {
		const info = await this.findServer();
		if (!info) return;
		const gone = () => {
			try {
				process.kill(info.pid, 0);
				return false;
			} catch {
				return true;
			}
		};
		try {
			process.kill(info.pid, "SIGTERM");
		} catch {
			return;
		}
		for (let tries = 0; tries < 100 && !gone(); tries++) await sleep(25);
		if (!gone()) process.kill(info.pid, "SIGKILL");
	}

	private launch(base: string): void {
		const log = openSync(join(base, "server.log"), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, PRIVATE);
		try {
			// pi may itself be a compiled binary; then the node on PATH runs the server.
			const node = /^node(\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : "node";
			const script = fileURLToPath(new URL("./server.ts", import.meta.url));
			const child = spawn(node, [script, this.agentDir], {
				cwd: base,
				detached: true,
				stdio: ["ignore", log, log],
				env: { ...process.env, PI_CODING_AGENT_DIR: this.agentDir },
			});
			child.on("error", () => {});
			child.unref();
		} finally {
			closeSync(log);
		}
	}
}
