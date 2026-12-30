import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { change, type Chat, type ChatEvent, isRunning, isWorking, readChat, type Worktree, WORKER_UPDATE } from "./chat.ts";
import { sameCheckout } from "./worktree.ts";
import { workerPrompts } from "./worker-prompts.ts";
import { scratch } from "./scratch.ts";

// Unlike a Rex block this is a logical worker id, stable across idle process restarts.
export const backgroundId = () => `pi:${process.pid}:${randomBytes(16).toString("hex")}`;
export const background = (block: string) => /^pi:\d+:[a-f0-9]{32}$/.test(block);
export function ownerAlive(block: string) {
	const pid = Number(block.split(":")[1]);
	return pid > 0 && isRunning(pid);
}

interface Launch {
	block: string;
	ctx: ExtensionContext;
	file: string;
	name: string;
	cwd: string;
	session?: string;
	worktree?: Worktree;
	command: string[];
	env: NodeJS.ProcessEnv;
}

/** The parent owns the process and its UI. The ordinary project chat still delivers all work. */
export function backgroundWorkers(pi: ExtensionAPI) {
	let shutdown = false;
	const prompts = workerPrompts();
	const workers = new Map<string, { wake: (chat: Chat) => void; stop: () => void; close: (save: boolean) => Promise<void> }>();
	pi.events.on(WORKER_UPDATE, data => {
		const { chat, events } = data as { chat: Chat; events: ChatEvent[] };
		// Grandchildren have their own supervisor. Only that process can act on its live handles.
		for (const event of events) {
			if (event.type !== "retire" && event.type !== "stop") continue;
			const agent = chat.agents.get(String(event.name));
			if (!agent || agent.gone || agent.block !== event.block) continue;
			const worker = workers.get(agent.block);
			if (event.type === "retire") void worker?.close(false).catch(() => {});
			else if (agent.stopped) worker?.stop();
		}
		for (const worker of workers.values()) worker.wake(chat);
	});

	async function start({ block, ctx, file, name, cwd, session, worktree, command, env }: Launch) {
		if (shutdown) throw new Error("Parent session ended during setup.");
		const temp = scratch();
		let child: ChildProcessWithoutNullStreams | undefined;
		let closed = false;
		let exited: Promise<void> = Promise.resolve();
		const gone = async (save: boolean, lost = false) => {
			workers.delete(block);
			temp.close();
			await change(file, (chat, add, at) => {
				const agent = chat.agents.get(name);
				if (agent?.block !== block || agent.gone) return;
				add({ type: "gone", name, by: agent.parent, at, lost: lost && isWorking(agent), resumable: save && !!session && existsSync(session) });
			});
		};
		const send = (message: unknown) => {
			if (child?.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n");
		};
		const stop = () => {
			send({ type: "abort" });
			prompts.cancel(block);
		};
		const close = async (save: boolean, lost = false) => {
			if (closed) return exited;
			closed = true;
			if (child) {
				stop();
				child.stdin.end();
				const timer = setTimeout(() => child?.kill("SIGKILL"), 4000);
				await exited;
				clearTimeout(timer);
			}
			await gone(save, lost);
		};
		const wake = (chat: Chat) => {
			const agent = chat.agents.get(name);
			if (closed || child || agent?.block !== block || agent.gone || agent.sleep === undefined || !isWorking(agent)) return;
			const failed = (error: unknown) => ctx.ui.notify(`Could not resume ${name}: ${error}`, "error");
			if (!session || !existsSync(session)) { void gone(false, true).catch(failed); return; }
			void launch(agent.sleep).catch(async error => {
				if (!closed) { await close(true, true); failed(error); }
			}).catch(failed);
		};
		const launch = async (from?: number) => {
			if (from !== undefined && worktree && !sameCheckout(worktree)) throw new Error(`Checkout of ${worktree.branch} changed. No work was sent.`);
			const proc = spawn(command[0]!, command.slice(1), {
				cwd, env: { ...env, TMPDIR: temp.path, PI_WORKER_ID: block, ...(from === undefined ? {} : { PI_CHAT_FROM: String(from) }) }, stdio: "pipe",
			});
			child = proc;
			// Don't let a broken pipe crash the lead, or mix the child's diagnostic stream into its terminal.
			proc.stderr.resume();
			proc.stdin.on("error", () => {});
			let ready = false;
			exited = new Promise<void>(resolve => proc.once("close", () => {
				child = undefined;
				prompts.cancel(block);
				resolve();
				if (closed || !ready) return;
				try {
					const chat = readChat(file);
					if (chat.agents.get(name)?.sleep !== undefined) { wake(chat); return; }
				} catch { /* Record the failure below, without throwing in a process callback. */ }
				void gone(true, true).catch(error => ctx.ui.notify(String(error), "error"));
			}));
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`Pi did not start '${name}' within 30 seconds.`)), 30_000);
				proc.once("error", reject);
				proc.once("close", () => { clearTimeout(timer); reject(new Error(`Pi exited while starting '${name}'.`)); });
				createInterface({ input: proc.stdout, crlfDelay: Infinity }).on("line", line => {
					let event;
					try { event = JSON.parse(line); } catch { return; }
					if (closed || child !== proc) return;
					if (event?.type === "extension_ui_request") prompts.handle(block, name, ctx, event, send);
					if (event?.type !== "response" || event.id !== "worker-ready") return;
					clearTimeout(timer);
					if (!event.success || event.data?.sessionFile !== session) return reject(new Error(`Pi could not open the session for '${name}'.`));
					ready = true;
					resolve();
				});
				send({ type: "get_state", id: "worker-ready" });
			});
			if (from !== undefined) await change(file, (chat, add, at) => {
				const agent = chat.agents.get(name);
				if (agent?.block === block && agent.sleep === from) add({ type: "awake", name, at, by: agent.parent });
			});
		};
		workers.set(block, { wake, close, stop });
		try { await launch(); }
		catch (error) { await close(false); throw error; }
	}
	return {
		start,
		owns: (block: string) => !shutdown && workers.has(block),
		async close(block: string) {
			const worker = workers.get(block);
			if (!worker) throw new Error("Close this background worker from the Pi session that started it.");
			await worker.close(false);
		},
		async shutdown() {
			shutdown = true;
			await Promise.all([...workers.values()].map(worker => worker.close(true)));
		},
	};
}
