// The project's chat: the file and its rules, shared by chat.ts (the tool and the
// delivery) and subagent.ts (Pi workers and guest tabs).
//
// Every pi session and subagent working in one project appends to one file,
// <agent dir>/chats/--<project>--.jsonl, one JSON line per event. A change holds a
// lock while it reads the chat and appends to it, so of two sessions claiming the
// same task, one lands. The file is the only thing the sessions share.
//
// A channel is a room inside the project's chat. Everyone working in the project is in
// #main, and that is where the first agent and the subagents it starts hand over tasks
// and reports. A subagent that starts subagents of its own gets a team channel with them
// (parser-team), so that its branch's hand-overs stay out of #main. Agents make further
// channels and add members. Anyone may read a channel; its members are who @everyone
// reaches there, and who may change its tasks.
//
// Who is told about a message is decided by the tags in its text: @parser tells the
// agent parser; @everyone tells the members of the channel it is said in; @children,
// @siblings and @parent tell those agents; a channel's name tells its members. The tags
// are turned into names once, when the message is written, and kept as its `to`. A
// message or reply without a tag is in the chat for whoever reads it, and nobody is told.
// A session that is told something says so with a `got`, which is the sender's receipt.
//
// A thread is a message or a task, with an id (#3) and replies. A direct message is a
// thread between two agents: only they find it in a listing and only they write in it,
// and everything they say to each other is one thread. It is private in where it goes,
// not locked: another agent can still read it by its id.
// A task is waiting (on tasks it needs), ready, claimed, blocked (for a person),
// completed, failed or canceled. A claim is a lease of 30 minutes: it runs out unless
// renewed, so a session that died gives its task back. Each claim raises the task's
// epoch, and only the holder of the current epoch may settle it.
//
// The events:
//   message  id, text, channel, to (who it tells; none tells nobody), report (a subagent's
//            result), dm (a direct message: `to` is its other member), figure (the file of a
//            picture that goes with it, in chats/figures)
//   task     id, title, text, channel, needs, to, tell (who of those it is for is told now, when
//            not all of them: one that is free. The others take it when they finish)
//   offer    task, to: an agent that is free is told of a task that was for it and that nobody took.
//            It writes that itself when it finishes; the keeper writes it when who was told let it lie
//   lapse    task, epoch, holder: a claim ran out, so the task is open again, and who made it is told
//   reply    on (thread id), text, to, figure
//   got      seq (the place in the chat of the message or reply it was told)
//   typing   on (a thread) or channel: this agent is writing a message there now; off: it gave up.
//            What it writes ends it, and so does half a minute without it.
//   channel  name, members, team (the agent whose team it is)
//   join     channel, names          leave  channel, names
//   claim    task, epoch, until        renew  task, epoch, until
//   settle   task, epoch, state (completed, failed, released, blocked), text, options
//   set      task, state (open, canceled), choice
//   lead     name, block, pid: a pi that I started myself took this name (main, main-2)
//   rename   from, to: that pi now goes by the name of its session; the old name still reaches it
//   left     name: that pi quit, so its name is free
//   agent    name, parent, block, harness (pi, claude, codex or agy), profile, purpose, model, thinking, worktree, files,
//            color (which of the agents' colours its name takes)
//   run      name, delivery (seq of the chat message that started it, absent for direct input)
//   prompt   name, waiting: its UI is waiting for a human response
//   pin      name, keepOpen: the user's automatic cleanup preference for this tab
//   idle     name: the agent's run ended with nothing to report. With `stopped`, it was stopped,
//            and the tasks it holds are paused until it is at work again
//   gone     name: its tab is closed. With `lost`, it was at work when the keeper found the tab gone,
//            and who started it is told
//   stop     name: end your current run; the tasks you hold are paused
// Each also carries `by` (the session that wrote it, as name@abcd) and `at`.

import { appendFileSync, closeSync, mkdirSync, openSync, readSync, rmdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { legacyChatFile, projectId } from "./chat-projects.ts";
import { type WorkerEvidence, type WorkerResult, workerResult } from "./worker-evidence.ts";
export { projectOf } from "./chat-route.ts";

/** How long "is typing" stands without the message it announced: after that the agent is taken to have dropped it. */
export const TYPING_MS = 30_000;
/** How long a task lies unclaimed with the agent that was told of it before the next free one is told. */
export const OFFER_MS = 3 * 60 * 1000;
/**
 * Who writes what no agent does: the keeper, a round of housekeeping that a pi I started myself makes
 * every half minute. It passes on tasks that lie unclaimed, and says when a claim ran out or a tab is gone.
 */
export const KEEPER = "keeper";
/** How long a claim lasts without a renewal; any chat action renews it. */
export const LEASE_MS = 30 * 60 * 1000;

export type State = "waiting" | "ready" | "claimed" | "paused" | "blocked" | "completed" | "failed" | "canceled";
type Base = "open" | "claimed" | "blocked" | "completed" | "failed" | "canceled";
const BASES: readonly string[] = ["open", "claimed", "blocked", "completed", "failed", "canceled"];
export const isOpen = (state: State) => state === "waiting" || state === "ready" || state === "claimed" || state === "paused" || state === "blocked";

/** Who acts: `id` is unique per session (main@a1b2), `name` is what a message or task is addressed to. */
export interface Who {
	id: string;
	name: string;
}
/** The person, acting through /chat. */
export const YOU: Who = { id: "you", name: "you" };
export const nameOf = (id: string) => id.split("@")[0] ?? id;
/** The channel everyone working in the project is in. Also the name of the first pi I start in a project. */
export const MAIN = "main";
/** The names a pi that I started myself can take: main, then main-2, main-3 while that one is running too. */
export const LEAD_NAME = /^main(-\d+)?$/;
/** The tag that tells the members of the channel a message is said in. */
export const EVERYONE = "everyone";
export const isFor = (who: Who, addressed: string[]) => addressed.includes(who.name) || addressed.includes(who.id);

/** The names a text tags: "@parser look at this" tags parser. An address like a@b.c tags nobody. */
export function tagsIn(text: string): string[] {
	return [...new Set([...text.matchAll(/(?:^|[\s(])@([a-z0-9_-]+)/gi)].map((match) => match[1]!.toLowerCase()))];
}

export interface Thread {
	id: number;
	/** Its place in the chat: the count of events up to it. */
	seq: number;
	/** When it was written. */
	at: number;
	task: boolean;
	/** A planned worker owns this task; its first offer follows checkout preparation. */
	dispatch?: boolean;
	/** The channel it is in; empty for a direct message. */
	channel: string;
	/** A task's title; empty for a message. */
	title: string;
	text: string;
	/** The file of a picture that goes with it, in chats/figures. */
	figure?: string;
	by: string;
	/** The names it tells: who it tags, who a direct message is to, or who a task is meant for; empty for nobody in particular. */
	to: string[];
	/** Who was told of it: of a task for several agents, not all of them. And when the last of them was. */
	told: string[];
	toldAt: number;
	/** A subagent's result, sent when its run ended. */
	report: boolean;
	worker?: WorkerResult;
	/** A direct message: its author and `to` are its members. */
	dm: boolean;
	needs: number[];
	base: Base;
	holder?: string;
	/** Who blocked it for a person, and so who goes on once it is decided. */
	blocker?: string;
	/** Who completed it, failed it or blocked it: whoever last settled it, and where in the chat. */
	settledBy?: string;
	settled: number;
	epoch: number;
	until: number;
	/** The result, the reason it failed, or what it is blocked on. */
	outcome: string;
	/** Older reports still linked by notifications. Show only when opening the thread. */
	previousResults?: string[];
	/** What a person may pick from to unblock it; empty for a plain approval. */
	options: string[];
	/** The option picked when it was unblocked. */
	choice?: string;
	question?: string;
	failures: number;
	replies: Reply[];
}

export interface Reply {
	by: string;
	text: string;
	figure?: string;
	/** Its place in the chat, which a receipt names. */
	seq: number;
	at: number;
	to: string[];
}

export interface Channel {
	name: string;
	members: string[];
	/** The agent whose team channel this is: it and the subagents it started. */
	team?: string;
	by: string;
}

export interface Worktree {
	root: string;
	path: string;
	branch: string;
	cwd: string;
	identity?: string;
	created?: boolean;
	createdBranch?: boolean;
	copied?: Record<string, string>;
}

/** A pi that I started myself in the project, as opposed to a subagent. */
export interface Lead {
	name: string;
	/** Named projects restore ownership by full session id, never by a reused pane. */
	session?: string;
	/** The Rex pane it runs in; empty outside Rex. A pi started again in the same pane takes the name again. */
	block: string;
	/** Its process, by which another pi sees whether it still runs. */
	pid: number;
	gone: boolean;
}

/** A worker, either supervised by Pi or running in a Rex tab. */
export interface Agent {
	name: string;
	/** Its place in the chat: the count of events up to its start. */
	seq: number;
	/** The name of the agent that started it; its reports go there. */
	parent: string;
	/** A background worker id, or the Rex pane for a guest or older Pi worker. */
	block: string;
	transcript?: string;
	ownerSession?: string;
	profileKey?: string;
	resumable?: boolean;
	interrupted?: boolean;
	/** Byte offset from which the next process must read chat after idle shutdown. */
	sleep?: number;
	/** The program it is: pi, claude for Claude Code, codex, or agy for Antigravity. */
	harness: string;
	/** The profile it was started with; empty for one from before profiles were noted. */
	profile: string;
	purpose: string;
	model: string;
	thinking: string;
	/** Total reported by Pi for this transcript at the end of its last run. */
	cost?: number;
	worktree?: Worktree;
	/** The task that started this incarnation of a batch worker. */
	dispatch?: number;
	/** The folder that holds what it was started with (its role prompt, another program's launcher and hooks); removed when it is closed. */
	files: string;
	startedAt: number;
	/** Where in the chat it was last given something to do, and where it last said its run ended. */
	told: number;
	reported: number;
	/** End of the last run, including a quiet stop after completing a task. */
	reportedAt: number;
	/** Start of the current assignment. Answering a follow-up doesn't erase its result. */
	workFrom: number;
	/** A follow-up written before the last report but delivered in a later run. */
	late?: { delivery: number; run: number };
	running: boolean;
	waiting: boolean;
	keepOpen: boolean;
	pinChangedAt: number;
	gone: boolean;
	/** Its run was stopped, by who started it or in its tab: the tasks it holds are paused until it is at work again. */
	stopped: boolean;
	/** Which of the agents' colours its name takes. */
	color: number;
}
/** How many colours there are for agents' names. */
export const AGENT_COLORS = 12;
/** The names of a direct message's members: who wrote it and who it is to. */
export const membersOf = (thread: Thread) => [...new Set([nameOf(thread.by), ...thread.to.map(nameOf)])];
export const isMember = (who: Who, thread: Thread) => membersOf(thread).includes(who.name);

export const isWorking = (agent: Agent) => !agent.gone && (agent.running || agent.told > agent.reported);

export type ChatEvent = Record<string, unknown>;

const textOf = (event: ChatEvent, key: string) => (typeof event[key] === "string" ? (event[key] as string) : undefined);
const numberOf = (event: ChatEvent, key: string) => (typeof event[key] === "number" ? (event[key] as number) : undefined);
const namesOf = (event: ChatEvent, key: string) => (Array.isArray(event[key]) ? (event[key] as unknown[]).filter((name): name is string => typeof name === "string") : []);

export class Chat {
	threads: Thread[] = [];
	agents = new Map<string, Agent>();
	leads = new Map<string, Lead>();
	/** Names that pis I started used to go by, and what each is called now: the old name still reaches it. */
	aliases = new Map<string, string>();
	channels = new Map<string, Channel>();
	/** Who is writing a message right now, by session, and where: in a thread, or as a new message in a channel. */
	typing = new Map<string, { on?: number; channel?: string; at: number }>();
	/** Receipts: for a message's or reply's place in the chat, the names that were told it. */
	got = new Map<number, Set<string>>();
	/** How many events have been applied: a place in the chat. */
	seq = 0;
	awake = 0;

	/** The name an agent goes by now, for one it may have gone by before. */
	nameNow(name: string): string {
		return this.aliases.get(name) ?? name;
	}

	/**
	 * Who took part in a thread and is still here: who wrote it, who replied, who was told in it, and
	 * who holds the task it is. The person is not among them.
	 */
	partOf(thread: Thread): string[] {
		const said = [thread, ...thread.replies];
		const names = [...said.map((one) => nameOf(one.by)), ...said.flatMap((one) => one.to), ...(thread.holder ? [nameOf(thread.holder)] : [])].map((name) => this.nameNow(name));
		return [...new Set(names)].filter((name) => name !== YOU.name && (this.agents.has(name) ? !this.agents.get(name)!.gone : this.isLead(name)));
	}

	/**
	 * Who is told of a new task for these: all of them, unless several are agents. Then of the agents
	 * only the first that is free is told, so one task does not start a run in each of them. The others
	 * can still claim it, and are told of it when they finish (nextFor).
	 */
	offerTo(to: string[]): string[] {
		const agents = to.filter((name) => this.agents.has(name) && !this.agents.get(name)!.gone);
		if (agents.length < 2) return to;
		const free = agents.find((name) => !isWorking(this.agents.get(name)!));
		return to.filter((name) => !this.agents.has(name) || name === free);
	}

	/** Reserve the name through checkout and tab creation, until the first offer. */
	reserved(name: string): Thread | undefined {
		return this.threads.find(t => t.dispatch && t.to[0] === name && !t.told.length && (t.base === "open" || t.base === "claimed"));
	}

	/**
	 * The next task for an agent that has finished: one that is for it, that nobody has claimed, and
	 * that it was not told of before. Not one that an agent still at work was told of: that one may be
	 * about to claim it.
	 */
	nextFor(name: string, now: number): Thread | undefined {
		const atWork = (told: string) => {
			const agent = this.agents.get(told);
			return agent !== undefined && isWorking(agent);
		};
		return this.threads.find((thread) => thread.task && !thread.dispatch && thread.to.includes(name) && !thread.told.includes(name) && !thread.told.some(atWork) && this.state(thread, now) === "ready");
	}

	/**
	 * A task to pass on, and the agent to tell of it: one for agents that nobody claimed, some minutes
	 * after the last of them was told, or of which none was. It goes to the next of them that is free and
	 * was not told. None when there is no such task.
	 */
	overdue(now: number): { thread: Thread; name: string } | undefined {
		for (const thread of this.threads) {
			if (!thread.task || thread.dispatch || this.state(thread, now) !== "ready") continue;
			if (thread.told.some((name) => this.agents.has(name)) && now - thread.toldAt < OFFER_MS) continue;
			const name = thread.to.find((one) => {
				const agent = this.agents.get(one);
				return agent !== undefined && !agent.gone && !isWorking(agent) && !thread.told.includes(one);
			});
			if (name) return { thread, name };
		}
		return undefined;
	}

	/** The tasks whose claim ran out and that nobody was told of yet. A paused task's claim does not run out. */
	lapsed(now: number): Thread[] {
		return this.threads.filter((thread) => thread.task && thread.base === "claimed" && thread.until <= now && !this.paused(thread));
	}

	/** Whether a claimed task is paused: the agent that holds it was stopped, and its tab is still there. */
	private paused(thread: Thread): boolean {
		const holder = this.agents.get(nameOf(thread.holder ?? ""));
		return holder !== undefined && holder.stopped && !holder.gone;
	}

	/** Whether an agent has something unfinished: a run it has not reported from, or a task it holds. */
	busy(agent: Agent, now: number): boolean {
		return isWorking(agent) || this.threads.some((thread) => thread.base === "claimed" && thread.until > now && nameOf(thread.holder ?? "") === agent.name);
	}

	/** An actual result from this incarnation, not just a quiet or interrupted run. */
	finished(agent: Agent, now: number): boolean {
		if (agent.gone || agent.stopped || agent.waiting || isWorking(agent)) return false;
		// A grandchild can outlive a manually closed intermediate tab.
		for (const other of this.agents.values()) {
			if (other.gone || other === agent) continue;
			const seen = new Set<string>();
			for (let parent = this.agents.get(other.parent); parent && !seen.has(parent.name); parent = this.agents.get(parent.parent)) {
				if (parent === agent) return false;
				seen.add(parent.name);
			}
		}
		const mine = (id: string | undefined) => id !== undefined && nameOf(id) === agent.name;
		let since = agent.workFrom;
		for (const t of this.threads) {
			if (t.task && isOpen(this.state(t, now)) && (mine(t.by) || mine(t.holder) || mine(t.blocker) || mine(t.settledBy) || t.to.some(mine) || t.told.some(mine))) return false;
			// A peer or the user gets a reply in the thread, not a new report to the parent.
			if (t.seq <= agent.workFrom || t.task || t.dm || t.report || !t.to.some(mine)) continue;
			const last = t.replies.findLast(r => mine(r.by) || r.to.some(mine));
			if (mine(last?.by)) continue;
			const question = last?.seq ?? t.seq;
			since = Math.max(since, agent.late?.delivery === question ? agent.late.run : question);
		}
		return this.threads.some((t) => (t.report && t.seq > since && mine(t.by)) || (t.task && t.settled > since && mine(t.settledBy) && (t.base === "completed" || t.base === "failed")));
	}

	/**
	 * The colour for an agent that starts now: the one it had, if it ran before; otherwise the one the
	 * fewest running agents have, so that no two share one while a colour is free.
	 */
	freeColor(name: string): number {
		const had = this.agents.get(name)?.color;
		if (had !== undefined) return had;
		const used = Array.from({ length: AGENT_COLORS }, () => 0);
		for (const agent of this.agents.values()) if (!agent.gone) used[agent.color % AGENT_COLORS]!++;
		return used.indexOf(Math.min(...used));
	}

	/** Whether a name is that of a pi I started myself. */
	isLead(name: string): boolean {
		return name === MAIN || this.leads.has(this.nameNow(name));
	}

	/** Who is in a channel. Everyone working in the project is in main. */
	members(channel: string): string[] {
		const running = [...this.leads.values()].filter((lead) => !lead.gone).map((lead) => lead.name);
		if (channel === MAIN) return [...(running.length ? running : [MAIN]), ...[...this.agents.values()].filter((agent) => !agent.gone).map((agent) => agent.name)];
		return this.channels.get(channel)?.members ?? [];
	}

	/** The names of who is writing a reply in this thread, or a new message in this channel, right now. */
	typingAt(place: { on: number } | { channel: string }, now: number): string[] {
		return [...this.typing].filter(([, at]) => now - at.at < TYPING_MS && ("on" in place ? at.on === place.on : at.on === undefined && at.channel === place.channel)).map(([by]) => nameOf(by));
	}

	/** Whether `name` is in a channel. Everyone is in main, also a session that nobody started as a subagent. */
	isIn(channel: string, name: string): boolean {
		return channel === MAIN || this.members(channel).includes(name);
	}

	/** The channels `name` is a member of, main first. */
	channelsOf(name: string): string[] {
		return [MAIN, ...[...this.channels.values()].filter((channel) => channel.members.includes(name)).map((channel) => channel.name)];
	}

	/** The team channel of a subagent that started subagents: where it and they talk. The first agent's team is #main itself. */
	teamOf(name: string): string | undefined {
		return this.isLead(name) ? undefined : [...this.channels.values()].find((channel) => channel.team === name)?.name;
	}

	/** The subagents `name` started that still run, and those they started, nearest first. */
	descendants(name: string): Agent[] {
		const children = [...this.agents.values()].filter((agent) => !agent.gone && agent.parent === name && agent.name !== name);
		return [...children, ...children.flatMap((child) => this.descendants(child.name))];
	}

	find(id: number): Thread | undefined {
		return this.threads.find((thread) => thread.id === id);
	}

	nextId(): number {
		return Math.max(0, ...this.threads.map((thread) => thread.id)) + 1;
	}

	state(thread: Thread, now: number): State {
		if (thread.base === "claimed" && this.paused(thread)) return "paused";
		if (thread.base === "claimed" && thread.until > now) return "claimed";
		if (thread.base !== "open" && thread.base !== "claimed") return thread.base;
		return thread.needs.some((need) => {
			const other = this.find(need);
			return other && other.base !== "completed";
		})
			? "waiting"
			: "ready";
	}

	private readonly mail = new Map<string, number>();
	hasMail(who: Who, since: number): boolean {
		return (this.mail.get(who.id) ?? 0) > since || (this.mail.get(who.name) ?? 0) > since;
	}

	holds(thread: Thread, me: Who, block?: string): boolean {
		const agent = this.agents.get(me.name);
		if (thread.base !== "claimed" || (block && (agent?.block !== block || agent.gone))) return false;
		if (thread.holder === me.id) return true;
		return !!thread.dispatch && thread.holder === me.name && !!agent && !agent.gone && agent.dispatch === thread.id;
	}

	private thread(event: ChatEvent): Thread | undefined {
		return this.find(numberOf(event, "task") ?? numberOf(event, "on") ?? -1);
	}

	/**
	 * Who an event is for: the names or session ids whose run it starts. Asked before the event
	 * is applied, because a settle clears the holder it speaks of.
	 */
	wakes(event: ChatEvent): string[] {
		const kind = textOf(event, "type");
		// A task for several tells who it names in `tell`: not every agent it is for.
		if (kind === "task" && Array.isArray(event.tell)) return namesOf(event, "tell");
		if (kind === "message" || kind === "task") return namesOf(event, "to");
		// A tab that went while its agent was at work: who started the agent.
		if (kind === "gone") {
			const lost = event.lost === true ? this.agents.get(textOf(event, "name") ?? "") : undefined;
			return lost && !lost.gone ? [this.nameNow(lost.parent)] : [];
		}
		const thread = this.thread(event);
		if (!thread) return [];
		if (kind === "offer") return namesOf(event, "to");
		// A claim that ran out goes to who made the task.
		if (kind === "lapse") return thread.base === "claimed" && numberOf(event, "epoch") === thread.epoch ? [thread.by] : [];
		// What is said in a direct message goes to its members.
		if (kind === "reply" && thread.dm) return membersOf(thread);
		// A reply goes to who it tags, and to nobody else.
		if (kind === "reply") return namesOf(event, "to");
		// How a task ended goes to who made it.
		if (kind === "settle") return numberOf(event, "epoch") === thread.epoch && textOf(event, "state") !== "released" ? [thread.by] : [];
		if (kind === "set") {
			// A decision goes to who asked for it; a cancel to who is working on it.
			if (thread.base === "blocked" && thread.blocker) return [thread.blocker];
			if (textOf(event, "state") === "canceled" && thread.base === "claimed" && thread.holder) return [thread.holder];
		}
		return [];
	}

	apply(event: ChatEvent): void {
		const woken = this.wakes(event);
		this.seq++;
		const kind = textOf(event, "type");
		const by = textOf(event, "by") ?? "";
		for (const who of woken) if (nameOf(who) !== nameOf(by) || kind === "offer") this.mail.set(who, this.seq);
		for (const agent of this.agents.values()) {
			// An agent that takes the next task itself is at work again, though the offer is its own.
			const told = (agent.name !== nameOf(by) || kind === "offer") && woken.some((who) => nameOf(who) === agent.name);
			if (told) {
				agent.told = this.seq;
				if (kind === "task" || kind === "offer" || (kind === "message" && !event.dm && !event.report && this.nameNow(nameOf(by)) === agent.parent)) agent.workFrom = this.seq;
			}
			// A stopped agent that is told something, or does something, is at work again: its tasks go on, claimed anew.
			if (agent.stopped && (told || (agent.name === nameOf(by) && !["gone", "prompt", "got", "cost"].includes(kind ?? "") && event.stopped !== true))) {
				agent.stopped = false;
				for (const thread of this.threads) if (thread.base === "claimed" && nameOf(thread.holder ?? "") === agent.name) thread.until = (numberOf(event, "at") ?? 0) + LEASE_MS;
			}
		}
		if (kind === "offer") {
			const offered = this.thread(event);
			if (!offered) return;
			offered.told.push(...namesOf(event, "to"));
			offered.toldAt = numberOf(event, "at") ?? offered.toldAt;
			return;
		}
		if (kind === "wake") {
			const at = numberOf(event, "at") ?? 0;
			const gap = at - Math.max(numberOf(event, "from") ?? at, this.awake);
			this.awake = Math.max(this.awake, at);
			if (gap > 0) for (const thread of this.threads) if (thread.task && thread.base === "claimed" && thread.until > at - gap) thread.until += gap;
			return;
		}
		if (kind === "lapse") {
			const lapsed = this.thread(event);
			if (lapsed?.base === "claimed" && numberOf(event, "epoch") === lapsed.epoch) {
				lapsed.base = "open";
				lapsed.holder = undefined;
			}
			return;
		}
		// What an agent was writing has arrived.
		if (kind === "message" || kind === "reply") this.typing.delete(by);
		if (kind === "typing") {
			if (event.off === true) this.typing.delete(by);
			else this.typing.set(by, { on: numberOf(event, "on"), channel: textOf(event, "channel"), at: numberOf(event, "at") ?? 0 });
			return;
		}
		if (kind === "message" || kind === "task") {
			const id = numberOf(event, "id");
			if (id === undefined) return;
			this.threads.push({
				id,
				seq: this.seq,
				at: numberOf(event, "at") ?? 0,
				task: kind === "task",
				...(event.dispatch === true ? { dispatch: true } : {}),
				channel: event.dm === true ? "" : (textOf(event, "channel") ?? MAIN),
				title: textOf(event, "title") ?? "",
				text: textOf(event, "text") ?? "",
				figure: textOf(event, "figure"),
				by,
				to: namesOf(event, "to"),
				told: woken,
				toldAt: numberOf(event, "at") ?? 0,
				report: event.report === true,
				worker: event.worker as WorkerResult | undefined,
				dm: event.dm === true,
				needs: Array.isArray(event.needs) ? event.needs.filter((need): need is number => typeof need === "number") : [],
				base: "open",
				settled: 0,
				epoch: 0,
				until: 0,
				outcome: "",
				options: [],
				failures: 0,
				replies: [],
			});
			const reporter = event.report === true ? this.agents.get(nameOf(by)) : undefined;
			if (reporter) {
				reporter.cost = numberOf(event, "cost") ?? reporter.cost;
				reporter.reported = this.seq;
				reporter.reportedAt = numberOf(event, "at") ?? 0;
				reporter.running = false;
			}
			return;
		}
		if (kind === "agent") {
			const name = textOf(event, "name");
			if (!name) return;
			const tree = event.worktree as Partial<Worktree> | undefined;
			this.agents.set(name, {
				name,
				parent: textOf(event, "parent") ?? nameOf(by),
				block: textOf(event, "block") ?? "",
				transcript: textOf(event, "transcript"),
				ownerSession: textOf(event, "ownerSession"),
				profileKey: textOf(event, "profileKey"),
				harness: textOf(event, "harness") ?? "pi",
				profile: textOf(event, "profile") ?? "",
				dispatch: numberOf(event, "dispatch"),
				purpose: textOf(event, "purpose") ?? "",
				model: textOf(event, "model") ?? "",
				thinking: textOf(event, "thinking") ?? "",
				worktree: tree && typeof tree.root === "string" && typeof tree.path === "string" && typeof tree.branch === "string" && typeof tree.cwd === "string" ? { root: tree.root, path: tree.path, branch: tree.branch, cwd: tree.cwd, identity: tree.identity, created: tree.created === true, createdBranch: tree.createdBranch === true, ...(tree.copied && typeof tree.copied === "object" ? { copied: tree.copied } : {}) } : undefined,
				files: textOf(event, "files") ?? "",
				seq: this.seq,
				startedAt: numberOf(event, "at") ?? 0,
				told: this.seq,
				reported: 0,
				reportedAt: 0,
				workFrom: this.seq,
				running: false,
				waiting: false,
				keepOpen: false,
				pinChangedAt: 0,
				gone: false,
				stopped: false,
				// One that was started before colours were handed out takes them in turn.
				color: numberOf(event, "color") ?? this.agents.get(name)?.color ?? this.agents.size % AGENT_COLORS,
			});
			return;
		}
		if (kind === "got") {
			const seq = numberOf(event, "seq");
			if (seq === undefined) return;
			const told = this.got.get(seq) ?? new Set<string>();
			told.add(nameOf(by));
			this.got.set(seq, told);
			return;
		}
		if (kind === "channel") {
			const name = textOf(event, "name");
			if (name && name !== MAIN && !this.channels.has(name)) this.channels.set(name, { name, members: [...new Set(namesOf(event, "members"))], team: textOf(event, "team"), by });
			return;
		}
		if (kind === "join" || kind === "leave") {
			const channel = this.channels.get(textOf(event, "channel") ?? "");
			if (!channel) return;
			const names = namesOf(event, "names");
			channel.members = kind === "join" ? [...new Set([...channel.members, ...names])] : channel.members.filter((member) => !names.includes(member));
			return;
		}
		if (kind === "lead" || kind === "left") {
			const name = textOf(event, "name");
			if (!name) return;
			if (kind === "lead") {
				this.leads.set(name, { name, session: textOf(event, "session"), block: textOf(event, "block") ?? "", pid: numberOf(event, "pid") ?? 0, gone: false });
				// The name is someone's own again, not another's old one.
				this.aliases.delete(name);
			} else if (this.leads.has(name)) this.leads.get(name)!.gone = true;
			return;
		}
		if (kind === "rename") {
			const from = textOf(event, "from");
			const to = textOf(event, "to");
			const lead = from ? this.leads.get(from) : undefined;
			if (!from || !to || !lead) return;
			// Everything that says the old name says the new one from here on, so it is one agent throughout.
			const name = (one: string) => (one === from ? to : one);
			const id = <T extends string | undefined>(one: T): T => (one !== undefined && nameOf(one) === from ? (`${to}${one.slice(from.length)}` as T) : one);
			this.leads.delete(from);
			this.leads.set(to, { ...lead, name: to });
			for (const [old, now] of this.aliases) if (now === from) this.aliases.set(old, to);
			this.aliases.set(from, to);
			for (const agent of this.agents.values()) agent.parent = name(agent.parent);
			for (const channel of this.channels.values()) channel.members = channel.members.map(name);
			for (const thread of this.threads) {
				Object.assign(thread, { by: id(thread.by), to: thread.to.map(name), holder: id(thread.holder), blocker: id(thread.blocker), settledBy: id(thread.settledBy) });
				for (const reply of thread.replies) Object.assign(reply, { by: id(reply.by), to: reply.to.map(name) });
			}
			for (const told of this.got.values()) if (told.delete(from)) told.add(to);
			return;
		}
		if (kind === "cost") {
			const agent = this.agents.get(textOf(event, "name") ?? "");
			if (agent) agent.cost = numberOf(event, "cost") ?? agent.cost;
			return;
		}
		if (kind === "sleep" || kind === "awake") {
			const agent = this.agents.get(textOf(event, "name") ?? "");
			if (agent) agent.sleep = kind === "sleep" ? numberOf(event, "cursor") : undefined;
			return;
		}
		if (kind === "prompt" || kind === "pin" || kind === "run" || kind === "idle" || kind === "gone" || kind === "stop") {
			const agent = this.agents.get(textOf(event, "name") ?? "");
			if (agent && kind === "prompt") agent.waiting = event.waiting === true;
			if (agent && kind === "pin") {
				agent.keepOpen = event.keepOpen === true;
				agent.pinChangedAt = numberOf(event, "at") ?? 0;
			}
			if (agent && kind === "run") {
				// A chat delivery can race the prior report. Don't mistake it for direct input.
				if (agent.told <= agent.reported) {
					const delivery = numberOf(event, "delivery");
					if (delivery !== undefined && delivery > agent.workFrom) agent.late = { delivery, run: this.seq };
					else agent.workFrom = this.seq;
				}
				agent.running = true;
			}
			if (agent && kind === "idle") {
				agent.cost = numberOf(event, "cost") ?? agent.cost;
				agent.reported = this.seq;
				agent.reportedAt = numberOf(event, "at") ?? 0;
				agent.running = false;
			}
			if (agent && kind === "gone") {
				agent.gone = true;
				agent.resumable = event.resumable === true;
				agent.interrupted = event.lost === true || agent.running || agent.stopped;
			}
			// A stop can overtake an undelivered assignment, in which case no agent_settled will follow.
			if (agent && kind === "stop" && !agent.running) agent.reported = this.seq;
			if (agent && (kind === "stop" || event.stopped === true)) agent.stopped = true;
			return;
		}
		const thread = this.thread(event);
		if (!thread) return;
		const epoch = numberOf(event, "epoch") ?? 0;
		if (kind === "reply") {
			thread.replies.push({ by, text: textOf(event, "text") ?? "", figure: textOf(event, "figure"), seq: this.seq, at: numberOf(event, "at") ?? 0, to: namesOf(event, "to") });
		} else if (kind === "claim") {
			thread.base = "claimed";
			thread.holder = by;
			thread.epoch = epoch;
			thread.until = numberOf(event, "until") ?? 0;
		} else if (kind === "renew") {
			if (epoch === thread.epoch && thread.base === "claimed") thread.until = numberOf(event, "until") ?? thread.until;
		} else if (kind === "settle") {
			if (epoch !== thread.epoch) return;
			const to = textOf(event, "state") === "released" ? "open" : textOf(event, "state");
			if (!to || !BASES.includes(to)) return;
			thread.base = to as Base;
			thread.settledBy = by;
			thread.settled = this.seq;
			thread.blocker = thread.base === "blocked" ? thread.holder : undefined;
			thread.holder = undefined;
			thread.outcome = textOf(event, "text") ?? "";
			thread.worker = event.worker as WorkerResult | undefined;
			if (thread.base === "failed") thread.failures++;
			if (thread.base === "blocked") {
				thread.question = thread.outcome;
				thread.options = namesOf(event, "options");
				thread.choice = undefined;
			}
		} else if (kind === "set") {
			const to = textOf(event, "state");
			if (!to || !BASES.includes(to)) return;
			const wasBlocked = thread.base === "blocked";
			if (to === "open" && thread.base === "completed" && thread.outcome) {
				(thread.previousResults ??= []).push(`Previous result by ${thread.settledBy} (before reopening):\n${thread.outcome}`);
			}
			thread.base = to as Base;
			thread.holder = undefined;
			thread.blocker = undefined;
			if (wasBlocked && thread.base === "open") thread.choice = textOf(event, "choice");
			if (thread.base === "open" && !wasBlocked) {
				if (!thread.dispatch) thread.told = [];
				thread.outcome = "";
				thread.worker = undefined;
			}
		}
	}
}

const ORDER: State[] = ["blocked", "claimed", "paused", "ready", "waiting", "completed", "failed", "canceled"];

/** The tasks in the order they are listed: what waits for a person first, then open ones by state, then finished ones. */
export function orderedTasks(chat: Chat, now: number): Thread[] {
	return ORDER.flatMap((state) => chat.threads.filter((thread) => thread.task && chat.state(thread, now) === state));
}

// ── the file ────────────────────────────────────────────────────────────────

/** The chat file of a project, in pi's agent folder. */
export function chatFile(agentDir: string, project: string): string {
	if (!project.startsWith("project:")) return legacyChatFile(agentDir, project);
	const id = project.slice(8);
	if (!projectId.test(id)) throw new Error("Invalid chat project ID.");
	return join(agentDir, "chats", "projects", "logs", `${id}.jsonl`);
}

/**
 * Who this session is. A subagent was given its name. A pi I started myself took one when it started
 * (takeLeadName), kept for the whole process in PI_CHAT_NAME.
 */
export function whoAmI(ctx: { sessionManager: { getSessionId(): string } }): Who {
	const name = process.env.PI_SUBAGENT || process.env.PI_CHAT_NAME || MAIN;
	return { id: `${name}@${ctx.sessionManager.getSessionId().slice(-4)}`, name };
}

export function sizeOf(file: string): number {
	try {
		return statSync(file).size;
	} catch {
		return 0;
	}
}

/** The events in the file's bytes from `start` to `end` (its end by default), and where the last whole line stops. */
export function readEvents(file: string, start: number, end = sizeOf(file)): { events: ChatEvent[]; offset: number } {
	if (end <= start) return { events: [], offset: start };
	const bytes = Buffer.alloc(end - start);
	let fd: number;
	try {
		fd = openSync(file, "r");
	} catch {
		return { events: [], offset: start };
	}
	let got: number;
	try {
		got = readSync(fd, bytes, 0, bytes.length, start);
	} finally {
		closeSync(fd);
	}
	const whole = bytes.subarray(0, bytes.lastIndexOf(0x0a, got - 1) + 1);
	const events: ChatEvent[] = [];
	for (const line of whole.toString("utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			events.push(JSON.parse(line));
		} catch {
			// A line that does not parse is skipped.
		}
	}
	return { events, offset: start + whole.length };
}

export function readChat(file: string): Chat {
	const chat = new Chat();
	for (const event of readEvents(file, 0).events) chat.apply(event);
	return chat;
}

// A free chat updates immediately (including for the keyboard UI). Contended writes wait
// in arrival order, without putting Pi's event loop to sleep. Keep transactions synchronous
// except for the bounded Rex close: no delivery may slip between its final check and exit.
const waiting = new Map<string, Promise<unknown>>();
type Transaction<T> = (chat: Chat, add: (event: ChatEvent) => void, now: number) => T | Promise<T>;

export function change<T>(file: string, act: Transaction<T>, ifBusy?: () => T): T | Promise<T> {
	mkdirSync(dirname(file), { recursive: true });
	const lock = `${file}.lock`;
	const attempt = (tries = 0): T | Promise<T> => {
		try {
			mkdirSync(lock);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10_000) rmdirSync(lock);
			} catch { /* A different writer removed it. */ }
			if (ifBusy) return ifBusy();
			if (tries > 400) throw new Error("The chat is locked by another session.");
			return new Promise<void>(resolve => setTimeout(resolve, 25)).then(() => attempt(tries + 1));
		}
		return commit(file, lock, act);
	};
	const prior = waiting.get(file);
	if (prior && ifBusy) return ifBusy();
	const result = prior ? prior.then(() => attempt(), () => attempt()) : attempt();
	if (result instanceof Promise) {
		waiting.set(file, result);
		const release = () => { if (waiting.get(file) === result) waiting.delete(file); };
		void result.then(release, release);
	}
	return result;
}

/** Read and apply the transaction only after acquiring the lock. Append only if it returns. */
function commit<T>(file: string, lock: string, act: Transaction<T>): T | Promise<T> {
	const release = () => rmdirSync(lock);
	let result: T | Promise<T> | undefined;
	try {
		const chat = readChat(file);
		const pending: string[] = [];
		const save = (value: T) => {
			if (pending.length) appendFileSync(file, pending.join(""));
			return value;
		};
		const now = Date.now();
		const add = (event: ChatEvent) => {
			const task = typeof event.task === "number" ? chat.find(event.task) : undefined;
			const reopened = event.type === "set" && event.state === "open" && task?.base !== "blocked";
			chat.apply(event);
			pending.push(`${JSON.stringify(event)}\n`);
			// Persist the consequences under the same lock, not when a session replays history.
			if (event.type === "gone" && (!event.resumable || event.lost)) {
				for (const held of chat.threads) {
					if (held.base !== "claimed" || nameOf(held.holder ?? "") !== event.name) continue;
					add({ type: "settle", at: now, by: held.holder, task: held.id, epoch: held.epoch,
						...(held.dispatch ? { state: "failed", text: "Worker exited without a result." } : { state: "released" }) });
				}
			}
			if (!task || (!reopened && !(event.type === "settle" && task.base === "completed"))) return;
			for (const next of chat.threads) {
				if (next.dispatch || !next.task || !(reopened ? next === task : next.needs.includes(task.id))) continue;
				if (chat.state(next, now) !== "ready") continue;
				const to = chat.offerTo(next.to.filter(name => !next.told.includes(name)));
				if (to.length) add({ type: "offer", at: now, by: KEEPER, task: next.id, to });
			}
		};
		result = act(chat, add, now);
		return result instanceof Promise ? result.then(save).finally(release) : save(result);
	} finally {
		if (!(result instanceof Promise)) release();
	}
}

/** Add a message to the chat, in main unless a channel is named; returns its id. */
export function say(file: string, me: Who, text: string, to: string[], report = false, channel: string = MAIN) {
	return change(file, (chat, add, now) => {
		const id = chat.nextId();
		add({ type: "message", by: me.id, at: now, id, text, ...(channel !== MAIN ? { channel } : {}), ...(to.length ? { to } : {}), ...(report ? { report: true } : {}) });
		return id;
	});
}

/** A subagent's result, for the agent that started it: said in that agent's team channel, or in main to the first agent. */
export function report(file: string, me: Who, parent: string, text: string, evidence?: WorkerEvidence, cost?: number, block?: string) {
	return change(file, (chat, add, now) => {
		const agent = chat.agents.get(me.name);
		if (block && (agent?.block !== block || agent.gone)) return;
		// A dispatched worker can finish explicitly via chat, or with a final labelled answer.
		const task = chat.find(agent?.dispatch ?? -1);
		if (task && chat.holds(task, me, block)) {
			const result = workerResult(text, evidence);
			if (!result.worker.outcome) result.text = `The worker gave no explicit outcome. ${result.text}`;
			const state = result.worker.outcome === "succeeded" ? "completed" : "failed";
			add({ type: "settle", task: task.id, epoch: task.epoch, by: me.id, at: now, state, ...result });
			add({ type: "idle", by: me.id, at: now, name: me.name, cost });
			return task.id;
		}
		const id = chat.nextId();
		// The parent may have taken its session's name since this subagent was told who started it.
		const to = chat.nameNow(parent);
		const channel = chat.teamOf(to) ?? MAIN;
		add({ type: "message", by: me.id, at: now, id, cost, ...workerResult(text, evidence), ...(channel !== MAIN ? { channel } : {}), to: [to], report: true });
		return id;
	});
}

export const isRunning = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
};

/**
 * Take a name for a pi that I started myself: the one this Rex pane had before, or the lowest that is
 * free of main, main-2, main-3. A name is free once its pi quit, or is found not to run any more.
 */
export function takeLeadName(file: string, sessionId: string, namedProject = false) {
	const pane = process.env.REX_BLOCK ?? "";
	const name = change(file, (chat, add, now) => {
		const mine = (lead: Lead) => lead.pid === process.pid;
		// A pi that ended without saying so, a crash, still holds its name: it is found out here.
		for (const lead of [...chat.leads.values()]) if (!lead.gone && !mine(lead) && !isRunning(lead.pid)) add({ type: "left", by: "", at: now, name: lead.name });
		const before = [...chat.leads.values()].find((lead) => namedProject
			? lead.session === sessionId && (mine(lead) || lead.gone)
			: mine(lead) || (lead.gone && pane && lead.block === pane));
		let taken = before?.name;
		for (let n = 1; !taken; n++) {
			const candidate = n === 1 ? MAIN : `${MAIN}-${n}`;
			// Free: no pi runs under it, and it is not the old name of one that runs, whose subagents still call it that.
			if (namedProject ? !chat.leads.has(candidate) && !chat.aliases.has(candidate) : chat.leads.get(candidate)?.gone !== false && chat.leads.get(chat.aliases.get(candidate) ?? "")?.gone !== false) taken = candidate;
		}
		add({ type: "lead", by: `${taken}@${sessionId.slice(-4)}`, at: now, name: taken, session: sessionId, block: pane, pid: process.pid });
		return taken;
	});
	return name instanceof Promise ? name.then(useName) : useName(name);
}

function useName(name: string) {
	process.env.PI_CHAT_NAME = name;
	return name;
}

/**
 * Go by the name of the session from now on: "Fix login redirect" is fix-login-redirect. The old name
 * still reaches this pi, so subagents that were told it keep reporting here. Returns the name it has now.
 */
export function renameLead(file: string, me: Who, sessionName: string) {
	const wanted = sessionName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
	if (!wanted || wanted === me.name) return me.name;
	const name = change(file, (chat, add, now) => {
		if (chat.leads.get(me.name)?.pid !== process.pid) return me.name;
		const taken = (one: string) => one === MAIN || one === EVERYONE || one === "you" || chat.leads.has(one) || chat.agents.has(one) || chat.channels.has(one) || chat.aliases.has(one) || chat.reserved(one);
		let free = wanted;
		for (let n = 2; taken(free); n++) free = `${wanted}-${n}`;
		add({ type: "rename", by: me.id, at: now, from: me.name, to: free });
		return free;
	});
	return name instanceof Promise ? name.then(useName) : useName(name);
}

/** Say that this pi, which I started myself, quit: its name is free. */
export function leaveLeadName(file: string, me: Who) {
	return change(file, (chat, add, now) => {
		if (chat.leads.get(me.name)?.pid === process.pid) add({ type: "left", by: me.id, at: now, name: me.name });
	});
}

/** Say that this session was told the messages at these places in the chat: the senders' receipts. */
export function acknowledge(file: string, me: Who, seqs: number[]) {
	if (seqs.length) return change(file, (_chat, add, now) => seqs.forEach((seq) => add({ type: "got", by: me.id, at: now, seq })));
}

/** Tell chat.ts, in this same pi, to read the file now: what a tool is about to announce is then already delivered. */
/**
 * An agent that has finished takes the next task that was for it and that nobody took: it is told of
 * it like of any task. Returns whether there was one.
 */
export function offerNext(file: string, me: Who) {
	return change(file, (chat, add, now) => {
		const next = chat.agents.has(me.name) ? chat.nextFor(me.name, now) : undefined;
		if (next) add({ type: "offer", by: me.id, at: now, task: next.id, to: [me.name] });
		return next !== undefined;
	});
}

/**
 * One round of the keeper: the agents whose tabs are gone are marked so, and who started one that was
 * at work is told; who made a task is told when its claim ran out; and a task that lies unclaimed is
 * passed on to the next free agent it is for. Returns whether anything was written. Each of these is
 * decided under the chat's lock from what the chat says then, so two pis keeping do not say it twice.
 */
export function keep(file: string, closed: Pick<Agent, "name" | "block" | "resumable">[], slept = 0) {
	const missing = (chat: Chat, { name, block }: Pick<Agent, "name" | "block">) => {
		const current = chat.agents.get(name);
		return current && !current.gone && current.block === block ? current : undefined;
	};
	const due = (chat: Chat, now: number) => slept > 0 || closed.some((one) => missing(chat, one)) || chat.lapsed(now).length > 0 || chat.overdue(now) !== undefined;
	if (!due(readChat(file), Date.now())) return false;
	return change(file, (chat, add, now) => {
		const before = chat.seq;
		if (slept > 0) add({ type: "wake", by: KEEPER, at: now, from: now - slept });
		for (const one of closed) {
			const agent = missing(chat, one);
			if (agent) add({ type: "gone", by: KEEPER, at: now, name: agent.name, resumable: one.resumable, ...(chat.busy(agent, now) ? { lost: true } : {}) });
		}
		for (const thread of chat.lapsed(now)) add({ type: "lapse", by: KEEPER, at: now, task: thread.id, epoch: thread.epoch, holder: nameOf(thread.holder ?? "") });
		for (let next = chat.overdue(now); next; next = chat.overdue(now)) add({ type: "offer", by: KEEPER, at: now, task: next.thread.id, to: [next.name] });
		return chat.seq > before;
	});
}

export const POLL = "chat:poll";
export const TASK_CHANGE = "chat:task-change";
export const WORKER_UPDATE = "chat:worker-update";
export const PARK = "chat:park";
/** The event, on pi's bus, that says this session was just told something from the chat, with who wrote it. */
export const TOLD = "chat:told";

/** What reached an agent from the chat during a run: who wrote it, where in the chat it is, and whether it was work (a new message of its own, not a reply in a thread or a direct message). */
export interface Asker {
	from: string;
	seq: number;
	work: boolean;
	/** The user's DM thread, and where the chat stood when the agent read it. */
	userDM?: number;
	since?: number;
}
/** What an event told to an agent was, for the above. A task is not work to report on: its result is kept on the task. */
export const askerOf = (event: ChatEvent, seq: number): Asker => ({ from: nameOf(textOf(event, "by") ?? ""), seq, work: event.type === "message" && event.dm !== true });

/**
 * Whether a subagent owes its parent a report of a run, given what reached it from the chat during the
 * run. It does when nothing did (it was started, or typed to in its tab), or when its parent gave it
 * work. When its parent only talked with it, what it answered in the chat is the answer, and its final
 * answer goes to its parent only if it answered nothing there. When only others wrote to it, it does not.
 * Nor when it settled a task of its parent's in the run and its parent wrote nothing to it since: the
 * result is on the task, and its parent was told of it.
 */
export function ranForParent(chat: Chat, me: string, parent: string, askers: Asker[]): boolean {
	const isParent = (name: string) => chat.nameNow(nameOf(name)) === chat.nameNow(parent);
	const agent = chat.agents.get(me);
	const runFrom = Math.max(agent?.seq ?? 0, agent?.reported ?? 0);
	const settled = Math.max(0, ...chat.threads.filter((thread) => thread.task && thread.base !== "open" && thread.settled > runFrom && nameOf(thread.settledBy ?? "") === me && isParent(thread.by)).map((thread) => thread.settled));
	const asked = askers.filter((asker) => isParent(asker.from) && asker.seq > settled);
	if (settled && !asked.length) return false;
	if (!askers.length || asked.some((asker) => asker.work)) return true;
	if (!asked.length) return false;
	// An interim @parent reply does not settle an offered dispatch.
	const job = agent?.dispatch && chat.find(agent.dispatch);
	if (job && job.base === "claimed" && nameOf(job.holder ?? "") === me && asked.some(a => a.seq === agent?.workFrom)) return true;
	const answered = (said: { by: string; seq: number; to: string[] }) => said.seq > asked[0]!.seq && nameOf(said.by) === me && said.to.some(isParent);
	return !chat.threads.some((thread) => answered(thread) || thread.replies.some(answered));
}
