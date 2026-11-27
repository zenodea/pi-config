/**
 * Board - tasks and notes shared by every pi session and subagent working in
 * one project.
 *
 * Each change is one JSON line in <agent dir>/boards/--<project>--.jsonl. A
 * change holds a lock while it reads the board and appends to it, so of two
 * sessions claiming the same task, one lands.
 *
 * A task is waiting (on tasks it needs), ready, claimed, blocked (for a
 * person), completed, failed or canceled. A claim is a lease of 30 minutes: it
 * runs out unless renewed, so a session that died gives its task back. Each
 * claim raises the task's epoch, and only the holder of the current epoch may
 * settle it, so an agent whose lease ran out cannot settle a task someone else
 * has since taken.
 *
 * Agents use the `board` tool. /boards is the board for me: blocked tasks
 * first; approve or decide, cancel, reopen, reply. The footer says how many
 * tasks wait for me.
 */

import { appendFileSync, mkdirSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";

/** How long a claim lasts without a renewal; any board action renews it. */
const LEASE_MS = 30 * 60 * 1000;
/** Failures after which an agent may not reopen a task: it should be rewritten instead. */
const RETRY_LIMIT = 3;

type State = "waiting" | "ready" | "claimed" | "blocked" | "completed" | "failed" | "canceled";
type Base = "open" | "claimed" | "blocked" | "completed" | "failed" | "canceled";
const BASES: readonly string[] = ["open", "claimed", "blocked", "completed", "failed", "canceled"];
const isOpen = (state: State) => state === "waiting" || state === "ready" || state === "claimed" || state === "blocked";

/** Who acts: `id` is unique per session (main@a1b2), `name` is what a task can be meant `for`. I act as `you`. */
interface Who {
	id: string;
	name: string;
}
const YOU: Who = { id: "you", name: "you" };

interface Thread {
	id: number;
	note: boolean;
	title: string;
	text: string;
	by: string;
	needs: number[];
	/** The agent name (or session id) the task is meant for; undefined for anyone. */
	for?: string;
	base: Base;
	holder?: string;
	epoch: number;
	until: number;
	/** The result, the reason it failed, or what it is blocked on. */
	outcome: string;
	/** What a person may pick from to unblock it; empty for a plain approval. */
	options: string[];
	/** The option picked when it was unblocked. */
	choice?: string;
	failures: number;
	replies: { by: string; text: string }[];
}

type BoardEvent = Record<string, unknown>;

class Board {
	threads: Thread[] = [];

	static load(text: string): Board {
		const board = new Board();
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			try {
				board.apply(JSON.parse(line));
			} catch {
				// A line that does not parse is skipped.
			}
		}
		return board;
	}

	find(id: number): Thread | undefined {
		return this.threads.find((thread) => thread.id === id);
	}

	nextId(): number {
		return Math.max(0, ...this.threads.map((thread) => thread.id)) + 1;
	}

	state(thread: Thread, now: number): State {
		if (thread.base === "claimed" && thread.until > now) return "claimed";
		if (thread.base !== "open" && thread.base !== "claimed") return thread.base;
		return thread.needs.some((need) => {
			const other = this.find(need);
			return other && other.base !== "completed";
		})
			? "waiting"
			: "ready";
	}

	apply(event: BoardEvent): void {
		const text = (key: string) => (typeof event[key] === "string" ? (event[key] as string) : undefined);
		const number = (key: string) => (typeof event[key] === "number" ? (event[key] as number) : undefined);
		const kind = text("type");
		if (kind === "task" || kind === "note") {
			const id = number("id");
			if (id === undefined) return;
			this.threads.push({
				id,
				note: kind === "note",
				title: text("title") ?? "",
				text: text("text") ?? "",
				by: text("by") ?? "",
				needs: Array.isArray(event.needs) ? event.needs.filter((need): need is number => typeof need === "number") : [],
				for: text("for"),
				base: "open",
				epoch: 0,
				until: 0,
				outcome: "",
				options: [],
				failures: 0,
				replies: [],
			});
			return;
		}
		const thread = this.find(number("task") ?? number("to") ?? -1);
		if (!thread) return;
		const epoch = number("epoch") ?? 0;
		if (kind === "reply") {
			thread.replies.push({ by: text("by") ?? "", text: text("text") ?? "" });
		} else if (kind === "claim") {
			thread.base = "claimed";
			thread.holder = text("by");
			thread.epoch = epoch;
			thread.until = number("until") ?? 0;
		} else if (kind === "renew") {
			if (epoch === thread.epoch && thread.base === "claimed") thread.until = number("until") ?? thread.until;
		} else if (kind === "settle") {
			if (epoch !== thread.epoch) return;
			const to = text("state") === "released" ? "open" : text("state");
			if (!to || !BASES.includes(to)) return;
			thread.base = to as Base;
			thread.holder = undefined;
			thread.outcome = text("text") ?? "";
			if (thread.base === "failed") thread.failures++;
			if (thread.base === "blocked") {
				thread.options = Array.isArray(event.options) ? event.options.filter((option): option is string => typeof option === "string") : [];
				thread.choice = undefined;
			}
		} else if (kind === "set") {
			const to = text("state");
			if (!to || !BASES.includes(to)) return;
			const wasBlocked = thread.base === "blocked";
			thread.base = to as Base;
			thread.holder = undefined;
			if (wasBlocked && thread.base === "open") thread.choice = text("choice");
			if (thread.base === "open" && !wasBlocked) thread.outcome = "";
		}
	}
}

/** The board file of a project folder. */
function boardFile(project: string): string {
	return join(getAgentDir(), "boards", `--${project.replace(/^\//, "").replace(/[/\\:]/g, "-")}--.jsonl`);
}

function readBoard(file: string): Board {
	try {
		return Board.load(readFileSync(file, "utf8"));
	} catch {
		return new Board();
	}
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * One change to the board. `act` sees the board as it is now and records events with `add`;
 * they reach the file only if `act` returns. The lock is a folder next to the file: making a
 * folder either succeeds or fails as a whole, on every file system.
 */
function change<T>(file: string, act: (board: Board, add: (event: BoardEvent) => void, now: number) => T): T {
	mkdirSync(dirname(file), { recursive: true });
	const lock = `${file}.lock`;
	for (let tries = 0; ; tries++) {
		try {
			mkdirSync(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				// A change takes milliseconds: a lock this old was left by a session that died.
				if (Date.now() - statSync(lock).mtimeMs > 10_000) rmdirSync(lock);
			} catch {
				// Someone else just removed it.
			}
			if (tries > 400) throw new Error("The board is locked by another session.");
			pause(25);
		}
	}
	try {
		const board = readBoard(file);
		const pending: string[] = [];
		const result = act(
			board,
			(event) => {
				board.apply(event);
				pending.push(`${JSON.stringify(event)}\n`);
			},
			Date.now(),
		);
		if (pending.length) appendFileSync(file, pending.join(""));
		return result;
	} finally {
		rmdirSync(lock);
	}
}

// ── what the tool and /boards say ───────────────────────────────────────────

/** The option `wanted` names: exactly, or as the start of just one of them, ignoring case. */
function pick(options: string[], wanted: string): string | undefined {
	const text = wanted.trim().toLowerCase();
	if (!text) return undefined;
	const exact = options.find((option) => option.toLowerCase() === text);
	if (exact) return exact;
	const starts = options.filter((option) => option.toLowerCase().startsWith(text));
	return starts.length === 1 ? starts[0] : undefined;
}

function holderNote(thread: Thread, state: State): string {
	if (state === "claimed") return ` by ${thread.holder ?? "someone"}`;
	if (state === "blocked" && thread.options.length) return ` (${thread.outcome} Choose: ${thread.options.join(" / ")})`;
	if (state === "blocked" && thread.outcome) return ` (${thread.outcome})`;
	return "";
}

const ORDER: State[] = ["blocked", "claimed", "ready", "waiting", "completed", "failed", "canceled"];

/** The threads in the order they are listed: open tasks by state, finished ones, then notes. */
function ordered(board: Board, now: number): Thread[] {
	const tasks = ORDER.flatMap((state) => board.threads.filter((thread) => !thread.note && board.state(thread, now) === state));
	return [...tasks, ...board.threads.filter((thread) => thread.note)];
}

function line(board: Board, thread: Thread, now: number): string {
	const replies = thread.replies.length ? ` · ${thread.replies.length} replies` : "";
	if (thread.note) return `#${thread.id} [note] ${thread.title} · by ${thread.by}${replies}`;
	const state = board.state(thread, now);
	const meant = thread.for ? ` · for ${thread.for}` : "";
	const needs = thread.needs.length ? ` · needs ${thread.needs.map((need) => `#${need}`).join(" ")}` : "";
	return `#${thread.id} [${state}${holderNote(thread, state)}] ${thread.title}${meant}${needs}${replies}`;
}

/** One line per thread; finished tasks only with `all`, otherwise just how many there are. */
function list(board: Board, now: number, all: boolean): string {
	const shown = ordered(board, now).filter((thread) => all || thread.note || isOpen(board.state(thread, now)));
	const hidden = board.threads.length - shown.length;
	const lines = shown.map((thread) => line(board, thread, now));
	if (hidden > 0) lines.push(`(${hidden} finished tasks hidden; state "all" shows them)`);
	return lines.length ? lines.join("\n") : "The board is empty.";
}

/** A thread in full: what it is, where it stands, and every reply. */
function describe(board: Board, thread: Thread, now: number): string {
	let out: string;
	if (thread.note) {
		out = `#${thread.id} note: ${thread.title}\nby ${thread.by}`;
	} else {
		const state = board.state(thread, now);
		out = `#${thread.id} ${thread.title}\n${state}${holderNote(thread, state)} · by ${thread.by}`;
		if (thread.for) out += ` · for ${thread.for}`;
		if (thread.needs.length) {
			out += ` · needs ${thread.needs
				.map((need) => {
					const other = board.find(need);
					return `#${need} (${other ? board.state(other, now) : "missing"})`;
				})
				.join(", ")}`;
		}
		if (thread.outcome && (state === "completed" || state === "failed")) out += `\n${state === "completed" ? "Result" : "Reason"}: ${thread.outcome}`;
		if (thread.choice) out += `\nDecided: ${thread.choice} (asked: ${thread.outcome})`;
		if (thread.failures > 0) out += `\nFailed ${thread.failures} time${thread.failures === 1 ? "" : "s"}${thread.failures >= RETRY_LIMIT ? "; rewrite it rather than reopen it" : ""}`;
	}
	if (thread.text) out += `\n\n${thread.text}`;
	for (const reply of thread.replies) out += `\n\n${reply.by}: ${reply.text}`;
	return out;
}

const DESCRIPTION = `The project's board, shared by every pi session and subagent working in this project: tasks with states, and notes. Each thread has an id (#3) and replies.
A task is waiting (on the tasks it needs), ready, claimed, blocked (until a person unblocks it), completed, failed or canceled. A claim lasts 30 minutes and any board action renews it; complete, fail, release or block a task you claimed. A task meant \`for\` an agent goes to that agent first.
Actions:
- list: open tasks and notes (state: "all" also shows finished ones). read: one thread in full.
- create (title, text, needs, for) or plan (tasks: [{key, title, text, needs: [earlier keys or task ids], for}]): add tasks. post (title, text): add a note.
- claim (id, or none for the next task ready for you), then complete (id, text: the result), fail (id, text: why), release (id: give it back), or block (id, text: what a person must do or decide; options: 2-9 choices when it is a decision).
- reply (id, text). unblock (id; text: the option picked, when it offered options), reopen, cancel (id): tasks you created. A decided task carries the choice; read it before you go on.
- A task that failed 3 times cannot be reopened by an agent: rewrite it as a new task, smaller or with what the failures taught, and cancel the old one.
- wait (id, timeout_seconds): until that task is settled or gets a reply; without id, until a task is ready for you.`;

const PARAMETERS = Type.Object({
	action: StringEnum(["list", "read", "create", "plan", "post", "claim", "complete", "fail", "release", "block", "reply", "unblock", "reopen", "cancel", "wait"] as const),
	id: Type.Optional(Type.Integer({ description: "Thread id, as in #3" })),
	title: Type.Optional(Type.String()),
	text: Type.Optional(Type.String({ description: "Details, a result, a reason, or a reply" })),
	needs: Type.Optional(Type.Array(Type.Integer(), { description: "Ids of tasks that must complete first" })),
	options: Type.Optional(Type.Array(Type.String(), { description: "block: the choices a person picks from" })),
	for: Type.Optional(Type.String({ description: "Agent name the task is meant for" })),
	tasks: Type.Optional(
		Type.Array(
			Type.Object({
				key: Type.String(),
				title: Type.String(),
				text: Type.Optional(Type.String()),
				needs: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Integer()]))),
				for: Type.Optional(Type.String()),
			}),
		),
	),
	state: Type.Optional(Type.String({ description: 'list: "all" to include finished tasks' })),
	timeout_seconds: Type.Optional(Type.Integer({ description: "wait: at most this long (default 300, up to 1800)" })),
});
type Params = Static<typeof PARAMETERS>;

/** Everything but wait: one locked change. Throws with the reason when the action cannot be done. */
function act(file: string, me: Who, person: boolean, params: Params): string {
	return change(file, (board, add, now) => {
		const record = (type: string, fields: BoardEvent) => add({ type, by: me.id, at: now, ...fields });
		const holds = (thread: Thread) => thread.base === "claimed" && thread.holder === me.id;
		const meantFor = (thread: Thread) => !thread.for || thread.for === me.name || thread.for === me.id;
		const thread = () => {
			if (params.id === undefined) throw new Error("id is required");
			const found = board.find(params.id);
			if (!found) throw new Error(`There is no #${params.id} on the board`);
			return found;
		};
		const task = () => {
			const found = thread();
			if (found.note) throw new Error(`#${found.id} is a note, not a task`);
			return found;
		};
		const create = (item: { title: string; text?: string; needs: number[]; for?: string }, note: boolean) => {
			const id = board.nextId();
			record(note ? "note" : "task", { id, title: item.title, ...(item.text ? { text: item.text } : {}), ...(item.needs.length ? { needs: item.needs } : {}), ...(item.for ? { for: item.for } : {}) });
			return id;
		};
		const text = params.text ?? "";
		const { action } = params;

		const result = ((): string => {
			switch (action) {
				case "list":
					return list(board, now, params.state === "all");
				case "read":
					return describe(board, thread(), now);
				case "post":
				case "create": {
					if (!params.title) throw new Error("title is required");
					for (const need of params.needs ?? []) {
						const other = board.find(need);
						if (!other) throw new Error(`needs: there is no #${need}`);
						if (other.note) throw new Error(`needs: #${need} is a note`);
					}
					const note = action === "post";
					const id = create({ title: params.title, text, needs: params.needs ?? [], for: params.for }, note);
					return `Added ${note ? "note" : "task"} #${id} ${params.title}`;
				}
				case "plan": {
					const items = params.tasks ?? [];
					if (!items.length) throw new Error("tasks is required");
					if (items.length > 100) throw new Error("A plan holds at most 100 tasks");
					const keys = new Map<string, number>();
					// A need: an earlier task's key, or an existing task's id (3 or "#3").
					const need = (ref: string | number, key: string): number => {
						if (typeof ref === "string" && keys.has(ref)) return keys.get(ref)!;
						const id = typeof ref === "number" ? ref : /^#?\d+$/.test(ref) ? Number(ref.replace("#", "")) : undefined;
						if (id === undefined) throw new Error(`${key} needs ${ref}, which is no earlier key in the plan and no task id`);
						const other = board.find(id);
						if (!other) throw new Error(`${key} needs #${id}, which does not exist`);
						if (other.note) throw new Error(`${key} needs #${id}, which is a note`);
						return id;
					};
					// Check every task before adding any, so a plan lands whole or not at all.
					const first = board.nextId();
					items.forEach((item, i) => {
						if (keys.has(item.key)) throw new Error(`Two tasks have the key ${item.key}`);
						for (const ref of item.needs ?? []) need(ref, item.key);
						keys.set(item.key, first + i);
					});
					keys.clear();
					const lines = items.map((item) => {
						const id = create({ title: item.title, text: item.text, needs: (item.needs ?? []).map((ref) => need(ref, item.key)), for: item.for }, false);
						keys.set(item.key, id);
						return `#${id} ${item.key} (${board.state(board.find(id)!, now)}) ${item.title}`;
					});
					return `Added ${items.length} tasks:\n${lines.join("\n")}`;
				}
				case "claim": {
					// The next task for me: one meant for me first, then one for anyone.
					const ready = board.threads.filter((candidate) => !candidate.note && board.state(candidate, now) === "ready");
					const found = params.id !== undefined ? task() : (ready.find((candidate) => candidate.for && meantFor(candidate)) ?? ready.find((candidate) => !candidate.for));
					if (!found) return "No task is ready for you.";
					const state = board.state(found, now);
					if (holds(found) && state === "claimed") return `You already hold #${found.id}.`;
					if (state !== "ready") throw new Error(`#${found.id} is ${state}${holderNote(found, state)}, so it cannot be claimed`);
					record("claim", { task: found.id, epoch: found.epoch + 1, until: now + LEASE_MS });
					return `Claimed #${found.id} ${found.title} for 30 minutes (any board action renews it).\n\n${describe(board, found, now)}`;
				}
				case "complete":
				case "fail":
				case "release":
				case "block": {
					const found = task();
					if (!holds(found)) {
						const state = board.state(found, now);
						throw new Error(`You do not hold #${found.id}: it is ${state}${holderNote(found, state)}. Claim it first.`);
					}
					const to = ({ complete: "completed", fail: "failed", release: "released", block: "blocked" } as const)[action];
					if ((to === "failed" || to === "blocked") && !text) throw new Error(`text is required: say ${to === "failed" ? "why it failed" : "what a person must do"}`);
					const options: string[] = [];
					for (const option of params.options ?? []) {
						const trimmed = option.trim();
						if (!trimmed) throw new Error("an option is empty");
						if (options.some((other) => other.toLowerCase() === trimmed.toLowerCase())) throw new Error(`options repeat ${trimmed}`);
						options.push(trimmed);
					}
					if (options.length && to !== "blocked") throw new Error("options go with block");
					if (options.length === 1 || options.length > 9) throw new Error("A decision offers 2 to 9 options");
					record("settle", { task: found.id, epoch: found.epoch, state: to, ...(text ? { text } : {}), ...(options.length ? { options } : {}) });
					const ready =
						found.base === "completed"
							? board.threads.filter((other) => !other.note && other.needs.includes(found.id) && board.state(other, now) === "ready").map((other) => ` #${other.id}`)
							: [];
					return `#${found.id} is ${board.state(found, now)}.${ready.length ? ` Now ready:${ready.join("")}.` : ""}`;
				}
				case "reply": {
					const found = thread();
					if (!text) throw new Error("text is required");
					record("reply", { to: found.id, text });
					return `Replied on #${found.id}.`;
				}
				case "unblock":
				case "reopen":
				case "cancel": {
					const found = task();
					if (!person && found.by !== me.id) throw new Error(`Only #${found.id}'s author (${found.by}) or a person can ${action} it`);
					const state = board.state(found, now);
					const allowed = action === "unblock" ? state === "blocked" : action === "reopen" ? !isOpen(state) : state !== "completed" && state !== "canceled";
					if (!allowed) throw new Error(`#${found.id} is ${state}, so it cannot be ${action === "cancel" ? "cancel" : action}ed`);
					if (action === "reopen" && !person && found.failures >= RETRY_LIMIT) {
						throw new Error(`#${found.id} has failed ${found.failures} times. Rewrite it as a new task (smaller, or using what the failures taught) and cancel this one.`);
					}
					if (action === "unblock" && found.options.length) {
						const choice = pick(found.options, text);
						if (!choice) throw new Error(`#${found.id} asks for a decision: put one of its options in text (${found.options.join(" / ")})`);
						record("set", { task: found.id, state: "open", choice });
						return `#${found.id} is ${board.state(found, now)}, decided: ${choice}.`;
					}
					record("set", { task: found.id, state: action === "cancel" ? "canceled" : "open" });
					return `#${found.id} is ${board.state(found, now)}.`;
				}
				default:
					throw new Error(`Unknown action ${action}`);
			}
		})();

		// Any action renews my claims that are a third of the way through their lease.
		for (const held of board.threads) {
			if (holds(held) && held.until > now && held.until - now <= (LEASE_MS * 2) / 3) record("renew", { task: held.id, epoch: held.epoch, until: now + LEASE_MS });
		}
		return result;
	});
}

/** Look at the board each second until the wait is over, the time is up, or the run is stopped. */
async function wait(file: string, me: Who, params: Params, signal: AbortSignal | undefined): Promise<string> {
	const seconds = Math.min(1800, Math.max(1, params.timeout_seconds ?? 300));
	const started = Date.now();
	let seenReplies: number | undefined;
	let seenState: State | undefined;
	for (;;) {
		const board = readBoard(file);
		const now = Date.now();
		if (params.id !== undefined) {
			const thread = board.find(params.id);
			if (!thread) throw new Error(`There is no #${params.id} on the board`);
			const state = board.state(thread, now);
			seenReplies ??= thread.replies.length;
			seenState ??= state;
			// Its state moved on (settled, decided, reopened), or it is finished already.
			if (!thread.note && (seenState !== state || !isOpen(state))) return describe(board, thread, now);
			if (thread.replies.length > seenReplies) return `New reply on #${thread.id}:\n\n${describe(board, thread, now)}`;
		} else {
			const ready = board.threads.find((thread) => !thread.note && board.state(thread, now) === "ready" && (!thread.for || thread.for === me.name || thread.for === me.id));
			if (ready) return `Ready for you:\n\n${describe(board, ready, now)}`;
		}
		if (now - started >= seconds * 1000) return `Nothing changed in ${seconds} seconds.`;
		await new Promise((resolve) => setTimeout(resolve, 1000));
		if (signal?.aborted) throw new Error("The wait was cancelled.");
	}
}

/** The transcript's one-line form of a board call. */
export function label(args: Partial<Params>): string {
	const { action, id, title } = args;
	if (action === "plan") return `Planned ${args.tasks?.length ?? 0} tasks on the board`;
	if (action === "list") return "Read the board";
	if (action === "create") return `Added a task: ${title ?? ""}`;
	if (action === "post") return `Posted a note: ${title ?? ""}`;
	if (action === "claim" && id === undefined) return "Claimed the next task";
	if (action === "wait" && id === undefined) return "Waited for a ready task";
	const verbs: Record<string, string> = { read: "Read", claim: "Claimed", complete: "Completed", fail: "Failed", release: "Released", block: "Blocked", reply: "Replied on", unblock: "Unblocked", reopen: "Reopened", cancel: "Canceled", wait: "Waited on" };
	return `${verbs[action ?? ""] ?? action ?? "board"} #${id ?? 0}`;
}

export default function (pi: ExtensionAPI) {
	// A subagent shares its parent's board, also when it works in a worktree of its own.
	const project = (ctx: ExtensionContext) => process.env.PI_BOARD_PROJECT || ctx.cwd;
	const file = (ctx: ExtensionContext) => boardFile(project(ctx));
	const me = (ctx: ExtensionContext): Who => {
		const name = process.env.PI_SUBAGENT || "main";
		return { id: `${name}@${ctx.sessionManager.getSessionId().slice(-4)}`, name };
	};

	// The footer: how many tasks wait for me.
	const showBlocked = (ctx: ExtensionContext) => {
		const board = readBoard(file(ctx));
		const now = Date.now();
		const blocked = board.threads.filter((thread) => !thread.note && board.state(thread, now) === "blocked").length;
		ctx.ui.setStatus("board", blocked ? `⚑ ${blocked} blocked` : undefined);
	};
	let timer: ReturnType<typeof setInterval> | undefined;
	pi.on("session_start", (_event, ctx) => {
		clearInterval(timer);
		if (!ctx.hasUI) return;
		showBlocked(ctx);
		// Other sessions and subagents change the board too.
		timer = setInterval(() => {
			try {
				showBlocked(ctx);
			} catch {
				clearInterval(timer);
			}
		}, 5000);
		timer.unref();
	});
	pi.on("session_shutdown", () => clearInterval(timer));

	pi.registerTool({
		name: "board",
		label: "Board",
		description: DESCRIPTION,
		promptSnippet: "Share tasks and notes with every agent working in this project",
		promptGuidelines: [
			"Use board when work is split between agents or sessions: plan the tasks with their needs, claim one before working on it, and complete or fail it when done. Block a board task only when a person must act.",
		],
		parameters: PARAMETERS,
		async execute(_id, params, signal, _onUpdate, ctx) {
			const text = params.action === "wait" ? await wait(file(ctx), me(ctx), params, signal) : act(file(ctx), me(ctx), false, params);
			if (ctx.hasUI) showBlocked(ctx);
			return { content: [{ type: "text", text }], details: undefined };
		},
		renderCall(args, theme) {
			return new Text(theme.fg("toolTitle", theme.bold("board ")) + theme.fg("muted", label(args)), 0, 0);
		},
	});

	pi.registerCommand("boards", {
		description: "The project's board: tasks agents share; approve, cancel, reopen, reply",
		handler: async (_args, ctx) => {
			for (;;) {
				const board = readBoard(file(ctx));
				const now = Date.now();
				const threads = ordered(board, now);
				if (!threads.length) return ctx.ui.notify("The board is empty.", "info");
				const rows = threads.map((thread) => line(board, thread, now));
				const row = await ctx.ui.select(`Board of ${project(ctx)}`, rows);
				const thread = row === undefined ? undefined : threads[rows.indexOf(row)];
				if (!thread) return;

				const state = thread.note ? undefined : board.state(thread, now);
				const decide = state === "blocked" ? thread.options.map((option) => `Decide: ${option}`) : [];
				const actions = [
					...decide,
					...(state === "blocked" && !decide.length ? ["Approve"] : []),
					"Reply",
					...(state && !isOpen(state) ? ["Reopen"] : []),
					...(state && state !== "completed" && state !== "canceled" ? ["Cancel the task"] : []),
					"Back",
				];
				const action = await ctx.ui.select(describe(board, thread, now), actions);
				try {
					if (action?.startsWith("Decide: ")) act(file(ctx), YOU, true, { action: "unblock", id: thread.id, text: action.slice("Decide: ".length) });
					else if (action === "Approve") act(file(ctx), YOU, true, { action: "unblock", id: thread.id });
					else if (action === "Reopen") act(file(ctx), YOU, true, { action: "reopen", id: thread.id });
					else if (action === "Cancel the task") act(file(ctx), YOU, true, { action: "cancel", id: thread.id });
					else if (action === "Reply") {
						const text = await ctx.ui.input(`Reply on #${thread.id}`);
						if (text?.trim()) act(file(ctx), YOU, true, { action: "reply", id: thread.id, text: text.trim() });
					}
				} catch (error) {
					ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
				}
				showBlocked(ctx);
			}
		},
	});
}
