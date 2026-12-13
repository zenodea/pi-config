import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import { type Meta, readRegularAbsolute } from "./store.ts";

/** In addition to server auth: only a user-activated form navigation, never a runtime fetch. */
export function trustedChatRequest(request: IncomingMessage, host: string): boolean {
	const h = request.headers;
	return request.method === "POST" && h.origin === `http://${host}` && h["sec-fetch-site"] === "same-origin" &&
		h["sec-fetch-mode"] === "navigate" && h["sec-fetch-user"] === "?1" &&
		(h["sec-fetch-dest"] === "document" || h["sec-fetch-dest"] === "iframe");
}

const chatDir = (agentDir: string) => join(agentDir, "artifacts", ".chats");
const key = (session: string, file: string | null) => createHash("sha256").update(JSON.stringify([session, file])).digest("hex");
const blockId = /^block:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The Pi TUI holds this file open until shutdown, including /new, /resume and /reload. */
export function registerChat(agentDir: string, session: string, sessionFile: string | null = null): () => void {
	const dir = chatDir(agentDir);
	const path = join(dir, `${key(session, sessionFile)}.${process.pid}`);
	let fd: number | undefined;
	const unregister = () => {
		if (fd === undefined) return;
		closeSync(fd);
		fd = undefined;
		try { rmSync(path); } catch { /* A stale record is not a live owner. */ }
	};
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		fd = openSync(path, constants.O_CREAT | constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
		writeFileSync(fd, JSON.stringify({ fd, block: process.env.REX_BLOCK }));
	} catch {
		// A read-only store must not prevent Pi from starting.
		unregister();
	}
	return unregister;
}

/** null: closed. Empty block: live outside Rex, so do not start a second writer. */
function liveBlock(agentDir: string, owner: string): string | null {
	let dir: string, entries: string[];
	try {
		dir = realpathSync(chatDir(agentDir));
		entries = readdirSync(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	for (const name of entries) {
		if (!name.startsWith(`${owner}.`)) continue;
		const pid = Number(name.slice(owner.length + 1));
		if (!Number.isSafeInteger(pid) || pid <= 0) continue;
		try {
			const path = join(dir, name);
			const { fd, block } = JSON.parse(readRegularAbsolute(path, 1024).toString());
			if (!Number.isSafeInteger(fd) || fd < 0) continue;
			process.kill(pid, 0);
			// On Linux also reject a reused PID after a crash.
			if (process.platform === "linux") {
				const held = statSync(`/proc/${pid}/fd/${fd}`), record = statSync(path);
				if (held.dev !== record.dev || held.ino !== record.ino) continue;
			}
			return typeof block === "string" && blockId.test(block) ? block : "";
		} catch (error) {
			if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
		}
	}
	return null;
}

/** Read just Pi's JSONL header; a transcript can be hundreds of megabytes. */
function savedCwd(agentDir: string, session: string, file: string): string | null {
	if (!isAbsolute(file) || !file.endsWith(".jsonl")) return null;
	try {
		const path = realpathSync(file);
		const roots = [join(agentDir, "sessions"), process.env.PI_CODING_AGENT_SESSION_DIR];
		if (!roots.some(root => {
			try { return root && isAbsolute(root) && path.startsWith(realpathSync(root) + sep); }
			catch { return false; }
		})) return null;
		const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
		try {
			if (!fstatSync(fd).isFile()) return null;
			const buf = Buffer.alloc(16 * 1024);
			const line = buf.subarray(0, readSync(fd, buf)).toString().split("\n", 1)[0];
			const header = JSON.parse(line);
			if (header.type !== "session" || header.id !== session || !isAbsolute(header.cwd) || !statSync(header.cwd).isDirectory()) return null;
			return header.cwd;
		} finally { closeSync(fd); }
	} catch { return null; }
}

const runRex = (args: string[]) => promisify(execFile)("rex", ["--autostart=false", ...args], { timeout: 3000 });

async function resume(agentDir: string, file: string, cwd: string): Promise<"resumed" | "unavailable"> {
	const { REX_BLOCK, DISPLAY, WAYLAND_DISPLAY, SSH_CONNECTION } = process.env;
	const desktop = process.platform === "linux" && !SSH_CONNECTION && (WAYLAND_DISPLAY || DISPLAY?.startsWith(":"));
	const pi = ["pi", "--agent-dir", agentDir, "--session", file];
	// The detached gallery can outlive its Rex pane. Probe before launching; never retry a timed-out launch.
	if (REX_BLOCK && blockId.test(REX_BLOCK) && (!desktop || await runRex(["whoami", "--json"])
		.then(({ stdout }) => JSON.parse(stdout).block_id === REX_BLOCK).catch(() => false))) {
		await runRex(["run", "-s", REX_BLOCK, "--shell=none", "--env", "PATH", "-c", cwd, "--", ...pi]);
	} else {
		if (!desktop) return "unavailable";
		// Ghostty -e takes literal argv. Don't propagate the detached server's Rex or subagent identity.
		const env: NodeJS.ProcessEnv = {};
		for (const name of ["PATH", "HOME", "USER", "SHELL", "LANG", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) env[name] = process.env[name];
		const terminal = spawn("ghostty", ["-e", ...pi], { cwd, env, detached: true, stdio: "ignore" });
		await once(terminal, "spawn");
		terminal.unref();
	}
	return "resumed";
}

// Coalesce double clicks while Pi starts up and registers the live owner.
const starting = new Map<string, ReturnType<typeof resume>>();

/** Accept only local store metadata. No path, command, terminal target or session ID comes from the browser. */
export async function openChat(agentDir: string, meta: Meta): Promise<"focused" | "resumed" | "unavailable" | "failed"> {
	const { session, sessionFile } = meta;
	if (!session || (process.env.REX_SERVER && !process.env.REX_SERVER.startsWith("unix:///"))) return "unavailable";
	try {
		const owner = key(session, sessionFile);
		const block = liveBlock(agentDir, owner);
		if (block !== null) {
			if (!block) return "unavailable";
			await runRex(["focus", "-s", block, "--", block]);
			return "focused";
		}
		if (!sessionFile) return "unavailable";
		const pending = starting.get(owner);
		if (pending) return await pending;
		const cwd = savedCwd(agentDir, session, sessionFile);
		if (!cwd) return "unavailable";
		const launch = resume(agentDir, sessionFile, cwd);
		starting.set(owner, launch);
		try { return await launch; }
		finally { setTimeout(() => starting.delete(owner), 5000).unref(); }
	} catch { return "failed"; }
}
