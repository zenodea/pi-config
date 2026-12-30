// What can be done in the project's chat, and what is said about it: the one
// implementation behind pi's chat tool (chat.ts), my /chat, and the pi-chat command
// that an agent in another harness runs in its shell (chat-cli.ts). Nothing here
// needs pi, so the command can run it with plain node.

import { change, type Chat, type ChatEvent, EVERYONE, isFor, isMember, isOpen, LEASE_MS, MAIN, membersOf, nameOf, orderedTasks, readChat, type State, tagsIn, type Thread, type Who } from "./chat.ts";
import { type WorkerEvidence, workerResult } from "./worker-evidence.ts";

/** How many messages a listing shows per channel; tasks are all shown. */
const RECENT = 20;
/** How long saying something waits for its receipts. */
const RECEIPT_MS = 1500;
/** Names a channel or an agent cannot take: they are tags. */
export const RESERVED = [EVERYONE, "children", "siblings", "parent", "you"];

/** One call on the chat: the action and what it needs. The tool's parameters and the command's flags both become this. */
export interface ChatCall {
	action: "read" | "say" | "dm" | "channel" | "leave" | "create" | "plan" | "claim" | "complete" | "fail" | "release" | "block" | "unblock" | "reopen" | "cancel" | "wait";
	id?: number;
	channel?: string;
	title?: string;
	text?: string;
	/** say: the file of a picture that goes with what is said, already drawn into chats/figures. */
	figure?: string;
	to?: string[];
	needs?: number[];
	options?: string[];
	/** complete: whether the task was achieved. A failed one does not open the tasks that need it. */
	outcome?: "succeeded" | "failed";
	tasks?: { key: string; title: string; text?: string; needs?: (string | number)[]; to?: string[] }[];
	state?: string;
	timeout_seconds?: number;
	/** Collected by the worker, not an argument exposed to the model. */
	evidence?: WorkerEvidence;
}

/** What was said in a call, for its receipts: the place in the chat, and who it tells. */
interface Sent {
	seq: number;
	to: string[];
}

// ── what the tool and /chat say ─────────────────────────────────────────────

/** The option `wanted` names: exactly, or as the start of just one of them, ignoring case. */
function pick(options: string[], wanted: string): string | undefined {
	const text = wanted.trim().toLowerCase();
	if (!text) return undefined;
	const exact = options.find((option) => option.toLowerCase() === text);
	if (exact) return exact;
	const starts = options.filter((option) => option.toLowerCase().startsWith(text));
	return starts.length === 1 ? starts[0] : undefined;
}

const firstLine = (text: string, max = 80) => {
	const line = text.trim().split("\n")[0] ?? "";
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

function holderNote(thread: Thread, state: State): string {
	if (state === "claimed") return ` by ${thread.holder ?? "someone"}`;
	if (state === "paused") return `: ${nameOf(thread.holder ?? "someone")} holds it and was stopped, and goes on with it when it is told something`;
	if (state === "blocked" && thread.options.length) return ` (${thread.outcome} Choose: ${thread.options.join(" / ")})`;
	if (state === "blocked" && thread.outcome) return ` (${thread.outcome})`;
	return "";
}

/** Who has been told a message, and who has not yet: " (delivered to a; not yet to b)". Empty when it tells nobody. */
export function receipt(chat: Chat, seq: number, to: string[]): string {
	const asked = to.filter((name) => name !== "you");
	if (!asked.length) return "";
	const got = chat.got.get(seq);
	const delivered = asked.filter((name) => got?.has(name));
	const pending = asked.filter((name) => !got?.has(name));
	return ` (${[delivered.length ? `delivered to ${delivered.join(", ")}` : "", pending.length ? `not yet to ${pending.join(", ")}` : ""].filter(Boolean).join("; ")})`;
}

/**
 * What was said to `name` in direct messages and not yet seen by it: the places in the chat of those
 * messages. For me, seeing one is opening it in /chat.
 */
export function unseen(chat: Chat, name: string, thread?: Thread): number[] {
	const threads = (thread ? [thread] : chat.threads).filter((one) => one.dm && membersOf(one).includes(name));
	return threads.flatMap((one) => [one, ...one.replies].filter((said) => nameOf(said.by) !== name && !chat.got.get(said.seq)?.has(name)).map((said) => said.seq));
}

function line(chat: Chat, thread: Thread, now: number): string {
	const replies = thread.replies.length ? ` · ${thread.replies.length} replies` : "";
	const to = thread.to.length ? ` to ${thread.to.join(", ")}` : "";
	if (thread.dm) return `#${thread.id} dm ${membersOf(thread).join(", ")}: ${firstLine(thread.replies.at(-1)?.text ?? thread.text)}${replies}`;
	if (!thread.task) return `#${thread.id} ${thread.by}${to}: ${firstLine(thread.text)}${replies}`;
	const state = chat.state(thread, now);
	const needs = thread.needs.length ? ` · needs ${thread.needs.map((need) => `#${need}`).join(" ")}` : "";
	return `#${thread.id} [${state}${holderNote(thread, state)}] ${thread.title}${to ? ` ·${to}` : ""}${needs}${replies}`;
}

/** One channel: its tasks, then its latest messages; finished tasks only with `all`, otherwise just how many there are. */
function channelLines(chat: Chat, channel: string, now: number, all: boolean): string[] {
	const tasks = orderedTasks(chat, now).filter((thread) => thread.channel === channel);
	const shown = tasks.filter((thread) => all || isOpen(chat.state(thread, now)));
	const messages = chat.threads.filter((thread) => !thread.task && !thread.dm && thread.channel === channel);
	const lines = shown.map((thread) => line(chat, thread, now));
	if (tasks.length > shown.length) lines.push(`(${tasks.length - shown.length} finished tasks hidden; state "all" shows them)`);
	if (messages.length > RECENT) lines.push(`(${messages.length - RECENT} earlier messages; read one by its id)`);
	lines.push(...messages.slice(-RECENT).map((thread) => line(chat, thread, now)));
	return lines;
}

/**
 * What `who` finds in the chat: the channels it is in (or just `only`), each with its tasks and latest
 * messages, then its direct messages. A person finds every channel and every direct message.
 */
export function list(chat: Chat, now: number, all: boolean, who: Who, person: boolean, only?: string): string {
	const mine = only ? [only] : person ? [MAIN, ...chat.channels.keys()] : chat.channelsOf(who.name);
	const sections = mine.map((name) => ({ name, lines: channelLines(chat, name, now, all) })).filter((section) => section.lines.length);
	const dms = only ? [] : chat.threads.filter((thread) => thread.dm && (person || isMember(who, thread)));
	const others = only ? [] : [...chat.channels.keys()].filter((name) => !mine.includes(name));
	if (!sections.length && !dms.length) return only ? `#${only} is empty.` : `The chat is empty.${others.length ? ` You are not in ${others.map((name) => `#${name}`).join(", ")}.` : ""}`;
	// One room and nothing else: no headings.
	if (!only && sections.length === 1 && sections[0]!.name === MAIN && !dms.length && !others.length) return sections[0]!.lines.join("\n");
	const out = sections.map((section) => [`#${section.name} (${chat.members(section.name).join(", ")})`, ...section.lines].join("\n"));
	if (dms.length) out.push(["Direct messages", ...dms.slice(-RECENT).map((thread) => line(chat, thread, now))].join("\n"));
	if (others.length) out.push(`You are not in ${others.map((name) => `#${name}`).join(", ")}; read one by naming it in channel.`);
	return out.join("\n\n");
}

/** A thread in full: what it is, where it stands, and every reply, each with who has been told it. */
export function describe(chat: Chat, thread: Thread, now: number): string {
	const to = thread.to.length ? ` · to ${thread.to.join(", ")}` : "";
	const where = thread.channel && thread.channel !== MAIN ? ` · in #${thread.channel}` : "";
	const replies = thread.replies.map((reply) => `\n\n${reply.by}${receipt(chat, reply.seq, reply.to)}: ${reply.text}`).join("");
	if (thread.dm) return `#${thread.id} direct messages of ${membersOf(thread).join(", ")}\n\n${thread.by}${receipt(chat, thread.seq, thread.to)}: ${thread.text}${replies}`;
	let out: string;
	if (!thread.task) {
		out = `#${thread.id} ${thread.report ? "report" : "message"} by ${thread.by}${to}${where}${receipt(chat, thread.seq, thread.to)}`;
	} else {
		const state = chat.state(thread, now);
		out = `#${thread.id} ${thread.title}\n${state}${holderNote(thread, state)} · by ${thread.by}${to}${where}`;
		if (thread.needs.length) {
			out += ` · needs ${thread.needs
				.map((need) => {
					const other = chat.find(need);
					return `#${need} (${other ? chat.state(other, now) : "missing"})`;
				})
				.join(", ")}`;
		}
		if (thread.outcome && (state === "completed" || state === "failed")) out += `\n${state === "completed" ? "Result" : "Reason"}: ${thread.outcome}`;
		if (thread.choice) out += `\nDecided: ${thread.choice} (asked: ${thread.question ?? thread.outcome})`;
		if (thread.failures > 0) out += `\nFailed ${thread.failures} time${thread.failures === 1 ? "" : "s"}`;
	}
	if (thread.text) out += `\n\n${thread.text}`;
	return out + replies;
}

/** Shorten only the wake-up, never the result in the thread. */
function workerNotice(thread: Thread, by: string): string {
	const { id, worker } = thread;
	const text = thread.task ? thread.outcome : thread.text;
	if (text.length <= 800 || by === "you" || worker?.outcome !== "succeeded") return text;
	// A successful review can still be telling us not to merge. “No merge blockers” isn't a warning.
	const warnings = text.replace(/[*_`]/g, "").replace(/\b(?:(?:no|not(?: a)?) (?:new )?(?:(?:merge|code|release|integration) )?blockers?|blockers?: none)\b/gi, "");
	if (/[?？]|\b(?:warnings?|blocked|blockers?|decisions?|hold release|(?:don['’]t|cannot|not)(?: safe to| be)? (?:merge[ds]?|deploy(?:ed)?|ship(?:ped)?)|(?:tests?|checks?|builds?) fail(?:s|ed|ing)?)\b/i.test(warnings)) return text;
	// “A failed write” in the analysis isn't a failed assignment. Keep explicit failed checks whole.
	if (/\bfailed\b/i.test(worker.checks ?? "") || /^[ \t*#-]*(?:failed\b|(?:result|verdict|outcome):.*\bfailed\b)/im.test(text)) return text;

	// The verdict often comes first, but a check's status or caveat can come last.
	const excerpt = (line: string) => {
		if (line.length <= 220) return line;
		const first = line.lastIndexOf(". ", 110);
		const last = line.indexOf(". ", line.length - 110);
		const head = first < 0 ? line.slice(0, 110).replace(/\s\S*$/, "") : line.slice(0, first + 1);
		const tail = last < 0 ? line.slice(-110).replace(/^\S*\s/, "") : line.slice(last + 2);
		return `${head} […] ${tail}`;
	};
	// workerResult appends the observed facts as the last line. Keep every exit status.
	const observed = worker.observed ? text.slice(text.lastIndexOf("\n")) : "";
	const body = text.slice(0, text.length - observed.length).replace(/^\W*outcome\W+succeeded[.* \t]*\r?\n/i, "").trim();
	// Checks and caveats can span several lines. Keep everything from the first such heading.
	const tail = body.search(/^[ \t*#-]*(?:checks?|open|risks?|caveats?)\**[ \t]*(?::|$)/im);
	if (tail === 0) return text;
	const result = tail < 0 ? body : body.slice(0, tail).trimEnd();
	const lead = worker.result ? result.split("\n", 1)[0]! : result;
	const lines = [excerpt(thread.task ? lead.replace(/^Result: /i, "") : lead)];
	if (!thread.task) lines.unshift("Outcome: succeeded");
	if (worker.result && !/^\W*result\b/i.test(lead) && result.includes(worker.result)) lines.push(`Result: ${excerpt(worker.result)}`);
	if (tail > 0) lines.push(body.slice(tail));
	const brief = `${lines.join("\n")}${observed}\n[Excerpt. Full report: chat read, id ${id} (guests: pi-chat read ${id})]`;
	return brief.length < text.length ? brief : text;
}

/** What a session is told about an event another session wrote. Asked after the event is applied. */
export function announce(chat: Chat, event: ChatEvent, now: number): string | undefined {
	const by = typeof event.by === "string" ? event.by : "someone";
	if (event.type === "gone") {
		if (event.lost !== true) return undefined;
		const held = chat.threads.filter((one) => one.base === "claimed" && nameOf(one.holder ?? "") === event.name).map((one) => `#${one.id} ${one.title}`);
		return `[chat] Worker ${String(event.name)} exited. It was at work and did not report.${held.length ? ` It held ${held.join(", ")}.` : ""}`;
	}
	const thread = chat.find(Number(event.id ?? event.on ?? event.task));
	if (!thread) return undefined;
	const to = thread.to.length ? ` to ${thread.to.join(", ")}` : "";
	const where = thread.channel && thread.channel !== MAIN ? ` in #${thread.channel}` : "";
	const named = thread.task ? thread.title : firstLine(thread.text, 60);
	// An agent is told there is a picture; it is drawn where I read the chat.
	const pictured = typeof event.figure === "string" ? "\n[with a figure, which the user sees in /chat]" : "";
	switch (event.type) {
		case "message":
			return `[chat #${thread.id} ${thread.report ? "report " : thread.dm ? "dm " : ""}from ${by}${to}${where}]\n${thread.report ? workerNotice(thread, by) : thread.text}${pictured}`;
		case "lapse":
			return `[chat #${thread.id} is free again${where}] ${thread.title}\n${typeof event.holder === "string" && event.holder ? event.holder : "Its holder"} claimed it and was not heard from for ${Math.round(LEASE_MS / 60_000)} minutes.`;
		case "offer":
			if (event.claimed && !thread.dispatch) return `[chat #${thread.id} task from ${thread.by}${to}${where}] ${thread.title}${thread.text ? `\n${thread.text}` : ""}\nYou already hold this task. Use chat complete, id ${thread.id}, with an outcome and result.`;
			if (event.claimed) return `[chat #${thread.id} task from ${thread.by}${to}${where}] ${thread.title}${thread.text ? `\n${thread.text}` : ""}\nAlready claimed for you. Complete #${thread.id} with an outcome and result, or start your final answer with Outcome: succeeded or Outcome: failed.`;
			return `[chat #${thread.id} task from ${thread.by}${to}${where}] ${thread.title}${thread.text ? `\n${thread.text}` : ""}\nIt is for you and nobody has taken it. Claim it before you work on it: chat claim, id ${thread.id}.`;
		case "task":
			return `[chat #${thread.id} task from ${by}${to}${where}] ${thread.title}${thread.text ? `\n${thread.text}` : ""}${thread.to.length ? `\nClaim it before you work on it: chat claim, id ${thread.id}.` : ""}`;
		case "reply":
			if (thread.dm) return `[chat #${thread.id} dm from ${by}]\n${typeof event.text === "string" ? event.text : ""}${pictured}`;
			return `[chat #${thread.id} reply from ${by} on "${named}"${where}]\n${typeof event.text === "string" ? event.text : ""}${pictured}`;
		case "settle": {
			const state = chat.state(thread, now);
			const what = state === "completed" ? "Result" : state === "failed" ? "Reason" : "It waits for a person";
			const text = state === "completed" ? workerNotice(thread, by) : thread.outcome;
			return `[chat #${thread.id} ${state} by ${by}${where}] ${thread.title}${text ? `\n${what}: ${text}` : ""}`;
		}
		case "set":
			if (event.state === "canceled") return `[chat #${thread.id} canceled by ${by}${where}] ${thread.title}\nStop working on it.`;
			return `[chat #${thread.id} ${thread.choice ? `decided by ${by}: ${thread.choice}` : `approved by ${by}`}${where}] ${thread.title}\nIt is ready again: claim it to go on.`;
		default:
			return undefined;
	}
}

// ── what can be done ────────────────────────────────────────────────────────

/** Who the tags of a message tell, as things stand now, and the names that are nobody's. */
function tell(chat: Chat, me: Who, channel: string, tags: string[]): { to: string[]; nobody: string[]; closed: string[] } {
	const to = new Set<string>();
	const nobody: string[] = [];
	const closed: string[] = [];
	const running = [...chat.agents.values()].filter((agent) => !agent.gone);
	const self = chat.agents.get(me.name);
	for (const typed of tags) {
		// A name an agent went by before still means that agent.
		const tag = chat.nameNow(typed);
		const agent = chat.agents.get(tag);
		if (tag === EVERYONE) chat.members(channel).forEach((name) => to.add(name));
		else if (tag === "children") running.filter((other) => other.parent === me.name).forEach((other) => to.add(other.name));
		else if (tag === "siblings") running.filter((other) => self && other.parent === self.parent).forEach((other) => to.add(other.name));
		else if (tag === "parent" && self) to.add(self.parent);
		else if (chat.channels.has(tag)) chat.members(tag).forEach((name) => to.add(name));
		else if (agent?.gone) closed.push(tag);
		else if (agent || chat.isLead(tag) || tag === "you") to.add(tag);
		else nobody.push(tag);
	}
	to.delete(me.name);
	return { to: [...to], nobody, closed };
}

/** Everything but wait, as one locked change: what it says, and what it said to whom. Throws with the reason when the action cannot be done. */
function perform(file: string, me: Who, person: boolean, params: ChatCall, signal?: AbortSignal) {
	return change(file, (chat, add, now) => {
		signal?.throwIfAborted();
		const block = process.env.PI_WORKER_ID;
		const worker = chat.agents.get(me.name);
		if (!person && block && (worker?.block !== block || worker.gone)) throw new Error("This worker was closed or replaced. Its chat actions are no longer valid.");
		const sent: Sent[] = [];
		const record = (type: string, fields: ChatEvent) => add({ type, by: me.id, at: now, ...fields });
		const holds = (thread: Thread) => chat.holds(thread, me, process.env.PI_WORKER_ID);
		const inChannel = (channel: string) => person || chat.isIn(channel, me.name);
		const thread = () => {
			if (params.id === undefined) throw new Error("id is required");
			const found = chat.find(params.id);
			if (!found) throw new Error(`There is no #${params.id} in the chat`);
			return found;
		};
		/** A task whose state I may change: only the members of its channel may. */
		const task = () => {
			const found = thread();
			if (!found.task) throw new Error(`#${found.id} is a message, not a task`);
			if (!inChannel(found.channel)) throw new Error(`Only the members of #${found.channel} (${chat.members(found.channel).join(", ")}) can change its tasks. You can still reply on #${found.id}.`);
			return found;
		};
		const names = (to: string[] | undefined) => [...new Set((to ?? []).map((name) => name.trim().replace(/^@/, "")).filter(Boolean))];
		const channelName = (given: string | undefined) => (given ?? "").trim().replace(/^#/, "").toLowerCase();
		/** The channel a new message or task goes in: main unless one is named. */
		const channel = () => {
			const name = channelName(params.channel) || MAIN;
			if (name !== MAIN && !chat.channels.has(name)) throw new Error(`There is no channel #${name}. There ${chat.channels.size ? `are: #${[MAIN, ...chat.channels.keys()].join(", #")}` : "is only #main"}. Make one with action channel.`);
			return name;
		};
		const inside = (name: string) => (name === MAIN ? {} : { channel: name });
		const told = (who: { to: string[]; nobody: string[]; closed: string[] }) =>
			`${who.to.length ? `, telling ${who.to.join(", ")}.` : ". Nobody is told: tag who must see it now (@name or @everyone)."}${who.nobody.length ? ` No agent is named ${who.nobody.join(", ")}.` : ""}${who.closed.length ? ` Closed: ${who.closed.join(", ")}.` : ""}`;
		/** For the tasks that not everyone they are for was told of: who was. */
		const offers: string[] = [];
		const create = (item: { title: string; text?: string; needs: number[]; to?: string[] }, where: string) => {
			const id = chat.nextId();
			const to = names(item.to);
			// For several agents, one that is free is told; the others take it when they finish.
			const waiting = item.needs.some(id => chat.find(id)?.base !== "completed");
			const tell = waiting ? [] : chat.offerTo(to);
			record("task", { id, title: item.title, ...inside(where), ...(item.text ? { text: item.text } : {}), ...(item.needs.length ? { needs: item.needs } : {}), ...(to.length ? { to } : {}), ...(tell.length < to.length ? { tell } : {}) });
			if (waiting) return id;
			if (tell.length < to.length) offers.push(`#${id}: ${tell.length ? `told to ${tell.join(", ")}` : "all it is for are at work"}; the others take it when they finish.`);
			// Who made the task knows it reached its agent, and does not send it again as a message.
			else {
				const running = to.filter((name) => chat.isLead(name) || chat.agents.get(name)?.gone === false);
				const absent = to.filter((name) => !running.includes(name));
				if (running.length) offers.push(`#${id}: ${running.join(", ")} ${running.length > 1 ? "were" : "was"} told of it and claims it: no message is needed as well.`);
				// One that is not running yet is started on the task, and not with the same words again.
				if (absent.length) offers.push(`#${id}: ${absent.join(", ")} ${absent.length > 1 ? "are" : "is"} not running. Start it on the task (subagent, task ${id}, no message): the task is its instructions.`);
			}
			return id;
		};
		const text = params.text?.trim() ?? "";
		const { action } = params;

		const result = ((): string => {
			switch (action) {
				case "read": {
					if (params.id === undefined) return list(chat, now, params.state === "all", me, person, params.channel ? channel() : undefined);
					const found = thread();
					if (found.dm && !person && !isMember(me, found)) throw new Error("Only members can read this direct message.");
					return [describe(chat, found, now), ...(found.previousResults ?? [])].join("\n\n");
				}
				case "say": {
					if (!text) throw new Error("text is required");
					if (params.id !== undefined) {
						const found = thread();
						if (found.dm && !person && !isMember(me, found)) throw new Error(`Only its members (${membersOf(found).join(", ")}) can write in #${found.id}. Send them a direct message of your own with dm.`);
						// In a direct message the other member is told; elsewhere, who the reply tags.
						const who = found.dm ? { to: membersOf(found).filter((name) => name !== me.name), nobody: [], closed: [] } : tell(chat, me, found.channel, tagsIn(text));
						// What the person says in a thread reaches everyone who took part in it, tagged or not. An agent's reply tells only who it tags.
						if (person && !found.dm) who.to = [...new Set([...who.to, ...chat.partOf(found)])];
						record("reply", { on: found.id, text, ...(who.to.length ? { to: who.to } : {}), ...(params.figure ? { figure: params.figure } : {}) });
						sent.push({ seq: chat.seq, to: who.to });
						return `Replied on #${found.id}${told(who)}`;
					}
					const where = channel();
					const who = tell(chat, me, where, tagsIn(text));
					// What the person says without a tag is still for someone: the agent whose team the channel is, or else the agent whose pi it was typed in.
					if (person && !tagsIn(text).length) {
						const lead = chat.nameNow(chat.channels.get(where)?.team ?? names(params.to)[0] ?? "");
						if (chat.isLead(lead) || chat.agents.get(lead)?.gone === false) who.to = [lead];
					}
					const id = chat.nextId();
					record("message", { id, text, ...inside(where), ...(who.to.length ? { to: who.to } : {}), ...(params.figure ? { figure: params.figure } : {}) });
					sent.push({ seq: chat.seq, to: who.to });
					return `Said #${id}${where === MAIN ? "" : ` in #${where}`}${told(who)}`;
				}
				case "dm": {
					if (!text) throw new Error("text is required");
					const to = names(params.to).filter((name) => name !== me.name);
					if (!to.length) throw new Error("to is required: name who the direct message is for");
					// To several, it is one direct message each: a conversation of more is a channel.
					return to
						.map((typed) => {
							const name = chat.nameNow(typed);
							const agent = chat.agents.get(name);
							if (agent?.gone) return `${name} is closed: nothing was sent to it.`;
							if (!agent && !chat.isLead(name) && name !== "you") return `No agent is named ${name}: nothing was sent.`;
							// Everything two agents say to each other is one thread.
							const existing = chat.threads.find((candidate) => candidate.dm && membersOf(candidate).length === 2 && membersOf(candidate).includes(me.name) && membersOf(candidate).includes(name));
							if (existing) {
								record("reply", { on: existing.id, text, to: [name] });
								sent.push({ seq: chat.seq, to: [name] });
								return `Sent in #${existing.id}, your direct messages with ${name}.`;
							}
							const id = chat.nextId();
							record("message", { id, text, to: [name], dm: true });
							sent.push({ seq: chat.seq, to: [name] });
							return `Sent #${id}, a direct message to ${name}.`;
						})
						.join("\n");
				}
				case "channel": {
					const name = channelName(params.channel ?? params.title);
					if (!/^[a-z0-9_-]+$/.test(name)) throw new Error("channel is required: its name, lowercase letters, digits, - or _");
					if (name === MAIN) throw new Error("Everyone is in #main already.");
					const adding = names(params.to);
					const existing = chat.channels.get(name);
					if (!existing) {
						if (RESERVED.includes(name) || chat.agents.has(name) || chat.reserved(name)) throw new Error(`${name} is a tag or an agent's name. Pick another name for the channel.`);
						const members = [...new Set([me.name, ...adding])];
						record("channel", { name, members });
						return `Made #${name} with ${members.join(", ")}.`;
					}
					// Members add others; anyone may join.
					if (adding.length && !inChannel(name)) throw new Error(`Only the members of #${name} (${existing.members.join(", ")}) can add others. Join it yourself first: channel without to.`);
					const fresh = (adding.length ? adding : [me.name]).filter((member) => !existing.members.includes(member));
					if (!fresh.length) return `#${name}: ${existing.members.join(", ")}.`;
					record("join", { channel: name, names: fresh });
					return `Added ${fresh.join(", ")} to #${name}: ${chat.members(name).join(", ")}.`;
				}
				case "leave": {
					const name = channelName(params.channel);
					if (name === MAIN) throw new Error("Nobody leaves #main.");
					if (!chat.channels.get(name)?.members.includes(me.name)) throw new Error(`You are not in #${name || "?"}.`);
					record("leave", { channel: name, names: [me.name] });
					return `Left #${name}.`;
				}
				case "create": {
					if (!params.title) throw new Error("title is required");
					const where = channel();
					if (!inChannel(where)) throw new Error(`Only the members of #${where} can add tasks to it.`);
					for (const need of params.needs ?? []) {
						const other = chat.find(need);
						if (!other) throw new Error(`needs: there is no #${need}`);
						if (!other.task) throw new Error(`needs: #${need} is a message`);
					}
					const id = create({ title: params.title, text, needs: params.needs ?? [], to: params.to }, where);
					return `Added task #${id} ${params.title}${where === MAIN ? "" : ` in #${where}`}${offers.length ? `\n${offers.join("\n")}` : ""}`;
				}
				case "plan": {
					const items = params.tasks ?? [];
					if (!items.length) throw new Error("tasks is required");
					const where = channel();
					if (!inChannel(where)) throw new Error(`Only the members of #${where} can add tasks to it.`);
					const keys = new Map<string, number>();
					// A need: an earlier task's key, or an existing task's id (3 or "#3").
					const need = (ref: string | number, key: string): number => {
						if (typeof ref === "string" && keys.has(ref)) return keys.get(ref)!;
						const id = typeof ref === "number" ? ref : /^#?\d+$/.test(ref) ? Number(ref.replace("#", "")) : undefined;
						if (id === undefined) throw new Error(`${key} needs ${ref}, which is no earlier key in the plan and no task id`);
						const other = chat.find(id);
						if (!other) throw new Error(`${key} needs #${id}, which does not exist`);
						if (!other.task) throw new Error(`${key} needs #${id}, which is a message`);
						return id;
					};
					// Check every task before adding any, so a plan lands whole or not at all.
					const first = chat.nextId();
					const resolved = items.map((item, i) => {
						if (keys.has(item.key)) throw new Error(`Two tasks have the key ${item.key}`);
						const needs = (item.needs ?? []).map((ref) => need(ref, item.key));
						keys.set(item.key, first + i);
						return { ...item, needs };
					});
					const lines = resolved.map((item) => {
						const id = create(item, where);
						return `#${id} ${item.key} (${chat.state(chat.find(id)!, now)}) ${item.title}`;
					});
					return `Added ${items.length} tasks${where === MAIN ? "" : ` in #${where}`}:\n${lines.join("\n")}${offers.length ? `\n${offers.join("\n")}` : ""}`;
				}
				case "claim": {
					// The next task for me, in a channel I am in: one meant for me first, then one for anyone.
					const ready = chat.threads.filter((candidate) => candidate.task && chat.state(candidate, now) === "ready" && inChannel(candidate.channel));
					const found = params.id !== undefined ? task() : (ready.find((candidate) => isFor(me, candidate.to)) ?? ready.find((candidate) => !candidate.to.length));
					if (!found) return "No task is ready for you.";
					if (found.dispatch && !found.told.length) throw new Error(`#${found.id} is reserved for dispatch.`);
					const state = chat.state(found, now);
					if ((state === "claimed" || state === "paused") && chat.nameNow(nameOf(found.holder ?? "")) === me.name) {
						if (found.holder === me.id) return `You already hold #${found.id}.`;
						record("claim", { task: found.id, epoch: found.epoch + 1, until: now + LEASE_MS });
						return `Claimed #${found.id} ${found.title} again: ${found.holder} was you in an earlier session.\n\n${describe(chat, found, now)}`;
					}
					const author = person || chat.nameNow(nameOf(found.by)) === me.name;
					if (author && params.id !== undefined && (state === "claimed" || state === "paused")) {
						const from = found.holder;
						record("claim", { task: found.id, epoch: found.epoch + 1, until: now + LEASE_MS });
						return `Took over #${found.id} ${found.title} from ${from}, which can no longer settle it.\n\n${describe(chat, found, now)}`;
					}
					if (state !== "ready") throw new Error(`#${found.id} is ${state}${holderNote(found, state)}, so it cannot be claimed`);
					record("claim", { task: found.id, epoch: found.epoch + 1, until: now + LEASE_MS });
					return `Claimed #${found.id} ${found.title} for 30 minutes (any chat action renews it).\n\n${describe(chat, found, now)}`;
				}
				case "complete":
				case "fail":
				case "release":
				case "block": {
					const found = task();
					if (!holds(found)) {
						const state = chat.state(found, now);
						throw new Error(`You do not hold #${found.id}: it is ${state}${holderNote(found, state)}. Claim it first.`);
					}
					if (action === "complete" && params.outcome !== "succeeded" && params.outcome !== "failed") throw new Error("outcome is required to complete a task: succeeded when it was achieved, failed when it was not");
					const failed = action === "fail" || (action === "complete" && params.outcome === "failed");
					const to = failed ? "failed" : ({ complete: "completed", fail: "failed", release: "released", block: "blocked" } as const)[action];
					if (to === "completed" && !text) throw new Error("text is required: say what was done and how it was checked");
					if (to === "completed" && /^\W*outcome\W+failed\b/i.test(text)) throw new Error("The result says it failed, so the outcome is failed, not succeeded");
					if ((to === "failed" || to === "blocked") && !text) throw new Error(`text is required: say ${to === "failed" ? "why it failed" : "what a person must do"}`);
					const options: string[] = [];
					for (const option of params.options ?? []) {
						const trimmed = option.trim();
						if (!trimmed) throw new Error("an option is empty");
						if (options.some((other) => other.toLowerCase() === trimmed.toLowerCase())) throw new Error(`options repeat ${trimmed}`);
						options.push(trimmed);
					}
					if (options.length && to !== "blocked") throw new Error("options go with block");
					if (options.length === 1) throw new Error("A decision offers at least two options");
					const result = to === "completed" || to === "failed" ? workerResult(text, params.evidence, failed ? "failed" : "succeeded") : text ? { text } : {};
					record("settle", { task: found.id, epoch: found.epoch, state: to, ...result, ...(options.length ? { options } : {}) });
					const ready =
						found.base === "completed"
							? chat.threads.filter((other) => other.task && other.needs.includes(found.id) && chat.state(other, now) === "ready").map((other) => ` #${other.id}`)
							: [];
					return `#${found.id} is ${chat.state(found, now)}.${ready.length ? ` Now ready:${ready.join("")}.` : ""}`;
				}
				case "unblock":
				case "reopen":
				case "cancel": {
					const found = task();
					if (!person && found.by !== me.id) throw new Error(`Only #${found.id}'s author (${found.by}) or a person can ${action} it`);
					const state = chat.state(found, now);
					if (action === "reopen" && found.dispatch && !found.told.length) throw new Error(`#${found.id} never started. Start a fresh batch instead.`);
					const used = action === "reopen" && chat.threads.find(t => t.dispatch && t.needs.includes(found.id) && (t.base === "claimed" || t.told.length));
					if (used) throw new Error(`#${found.id} was already supplied to #${used.id}. Start a fresh batch instead.`);
					const allowed = action === "unblock" ? state === "blocked" : action === "reopen" ? !isOpen(state) : state !== "completed" && state !== "canceled";
					if (!allowed) throw new Error(`#${found.id} is ${state}, so it cannot be ${action === "cancel" ? "cancel" : action}ed`);
					if (action === "unblock" && found.options.length) {
						const choice = pick(found.options, text);
						if (!choice) throw new Error(`#${found.id} asks for a decision: put one of its options in text (${found.options.join(" / ")})`);
						record("set", { task: found.id, state: "open", choice });
						return `#${found.id} is ${chat.state(found, now)}, decided: ${choice}.`;
					}
					record("set", { task: found.id, state: action === "cancel" ? "canceled" : "open" });
					return `#${found.id} is ${chat.state(found, now)}.`;
				}
				default:
					throw new Error(`Unknown action ${action}`);
			}
		})();

		// Any action renews my claims that are a third of the way through their lease.
		for (const held of chat.threads) {
			if (holds(held) && held.until > now && held.until - now <= (LEASE_MS * 2) / 3) record("renew", { task: held.id, epoch: held.epoch, until: now + LEASE_MS });
		}
		return { text: result, sent };
	});
}

/** One call on the chat. */
export function act(file: string, me: Who, person: boolean, params: ChatCall) {
	const result = perform(file, me, person, params);
	return result instanceof Promise ? result.then(r => r.text) : result.text;
}

/**
 * One call on the chat, with its receipts: after saying something that tells someone, wait a moment for
 * them to say they have it. An agent at work in another harness, or one that is closed, has not by then.
 */
export async function actConfirmed(file: string, me: Who, person: boolean, params: ChatCall, signal?: AbortSignal): Promise<string> {
	const { text, sent } = await perform(file, me, person, params, signal);
	const asked = sent.map((one) => ({ seq: one.seq, to: one.to.filter((name) => name !== "you") })).filter((one) => one.to.length);
	if (!asked.length) return text;
	const started = Date.now();
	for (;;) {
		const chat = readChat(file);
		const delivered = [...new Set(asked.flatMap((one) => one.to.filter((name) => chat.got.get(one.seq)?.has(name))))];
		const pending = [...new Set(asked.flatMap((one) => one.to.filter((name) => !chat.got.get(one.seq)?.has(name))))];
		if (!pending.length || Date.now() - started >= RECEIPT_MS) {
			return `${text}\n${[delivered.length ? `Delivered to ${delivered.join(", ")}.` : "", pending.length ? `Not confirmed yet: ${pending.join(", ")}. Read the thread later to see whether it arrived.` : ""].filter(Boolean).join(" ")}`;
		}
		await new Promise((resolve) => setTimeout(resolve, 150));
	}
}

/** Look at the chat each second until the wait is over, the time is up, or the run is stopped. */
export async function wait(file: string, me: Who, params: ChatCall, signal: AbortSignal | undefined): Promise<string> {
	const seconds = Math.max(1, params.timeout_seconds ?? 300);
	const started = Date.now();
	let seenReplies: number | undefined;
	let seenState: State | undefined;
	let since: number | undefined;
	for (;;) {
		const chat = readChat(file);
		const now = Date.now();
		if (params.id !== undefined) {
			const thread = chat.find(params.id);
			if (!thread) throw new Error(`There is no #${params.id} in the chat`);
			if (thread.dm && !isMember(me, thread)) throw new Error("Only members can read this direct message.");
			const state = chat.state(thread, now);
			seenReplies ??= thread.replies.length;
			seenState ??= state;
			// Its state moved on (settled, decided, reopened), or it is finished already.
			if (thread.task && (seenState !== state || !isOpen(state))) return describe(chat, thread, now);
			if (thread.replies.length > seenReplies) return `New reply on #${thread.id}:\n\n${describe(chat, thread, now)}`;
		} else {
			const ready = chat.threads.find((thread) => thread.task && chat.state(thread, now) === "ready" && chat.isIn(thread.channel, me.name) && (!thread.to.length || isFor(me, thread.to)));
			if (ready) return `Ready for you:\n\n${describe(chat, ready, now)}`;
		}
		since ??= chat.seq;
		if (chat.hasMail(me, since)) return "A new chat message is waiting for you.";
		if (now - started >= seconds * 1000) return `Nothing changed in ${seconds} seconds.`;
		await new Promise((resolve) => setTimeout(resolve, 1000));
		if (signal?.aborted) throw new Error("The wait was cancelled.");
	}
}

/** The transcript's one-line form of a chat call. */
export function label(args: Partial<ChatCall>): string {
	const { id, title } = args;
	const action = args.action === "complete" && args.outcome === "failed" ? "fail" : args.action;
	if (action === "plan") return `Planned ${args.tasks?.length ?? 0} tasks in the chat`;
	if (action === "read" && id === undefined) return "Read the chat";
	if (action === "say" && id === undefined) return `Said  ${firstLine(args.text ?? "", 60)}`;
	if (action === "say") return `Replied on #${id}`;
	if (action === "dm") return `Messaged ${args.to?.join(", ") ?? ""} directly  ${firstLine(args.text ?? "", 60)}`;
	if (action === "channel") return `Channel #${args.channel ?? title ?? ""}${args.to?.length ? `: added ${args.to.join(", ")}` : ""}`;
	if (action === "leave") return `Left #${args.channel ?? ""}`;
	if (action === "create") return `Added a task: ${title ?? ""}`;
	if (action === "claim" && id === undefined) return "Claimed the next task";
	if (action === "wait" && id === undefined) return "Waited for a ready task";
	const verbs: Record<string, string> = { read: "Read", claim: "Claimed", complete: "Completed", fail: "Failed", release: "Released", block: "Blocked", unblock: "Unblocked", reopen: "Reopened", cancel: "Canceled", wait: "Waited on" };
	return `${verbs[action ?? ""] ?? action ?? "chat"} #${id ?? 0}`;
}

