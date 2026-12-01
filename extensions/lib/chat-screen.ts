// The chat as a screen of its own in pi, laid out the way Slack is. chat.ts opens it for
// /chat over the whole terminal.
//
//   left     the channels and the direct messages
//   middle   the open channel: each message a block, with who said it in their colour, when,
//            and all of what they said; a task is a card that says where it stands
//   right    a message's thread, when one is open and the terminal is wide enough for three
//            columns; in a narrower one the thread takes the middle
//
// What I type goes into the box at the bottom, always. The keys that move are the ones my
// lists use everywhere else, and nothing on the screen explains them:
//
//   ctrl+j, ctrl+k  another channel; in a channel, another message; in a thread, another reply
//   ctrl+l          in: the channel's messages, then the picked message's thread
//   ctrl+h          back out: thread, messages, channels
//   enter           say what is typed: in the open channel, or as a reply in the open thread.
//                   With nothing typed: in, like ctrl+l, or approve the task that waits for it
//   1-9             with nothing typed, in the thread of a task that asks for a decision: decide it
//   ctrl+x, ctrl+r  in a task's thread: cancel it, reopen it
//   escape          back out like ctrl+h, and from the channels, close
//
// The arrows and tab move as well. Tags in what I write decide who is told, as for the
// agents: @parser, @everyone. While the word I am typing starts with @, the names it can
// become are listed above the box: ctrl+j and ctrl+k pick one, enter or tab takes it.

import { type Component, type Focusable, Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Chat, EVERYONE, isOpen, MAIN, membersOf, nameOf, type State, type Thread } from "./chat.ts";

export interface Paint {
	fg(color: any, text: string): string;
	bg(color: any, text: string): string;
	bold(text: string): string;
	inverse(text: string): string;
}
export interface Keys {
	matches(data: string, id: any): boolean;
}
export interface Screen {
	requestRender(): void;
	terminal: { rows: number };
}

/** What the screen does to the chat. Each says what happened, or throws with why it could not. */
export interface ChatActions {
	/** The chat as it is now. */
	read(): Chat;
	/** Say `text`: as a reply on thread `id`, or as a new message in `channel`. */
	say(text: string, id?: number, channel?: string): string;
	unblock(id: number, choice?: string): string;
	reopen(id: number): string;
	cancel(id: number): string;
}

const MARK: Record<State, [mark: string, color: string]> = {
	blocked: ["⚑", "warning"],
	claimed: ["◐", "accent"],
	ready: ["○", "muted"],
	waiting: ["○", "muted"],
	completed: ["✓", "success"],
	failed: ["✗", "error"],
	canceled: ["–", "muted"],
};
/** The colours agents' names take, in the order the agents were started. */
const NAME_COLORS = ["mdLink", "success", "syntaxType", "error", "syntaxNumber"];
/** From this width on, a thread opens beside its channel and not in its place. */
const THREE_COLUMNS = 110;

const clock = (at: number) => (at ? new Date(at).toTimeString().slice(0, 5) : "");

/** A row of the left column: a heading, a channel, or a direct message. Headings are passed over. */
type Place = { head: string } | { channel: string } | { dm: Thread };
/** One thing said: a message, or a reply in its thread. */
interface Said {
	by: string;
	at: number;
	text: string;
}

export class ChatScreen implements Component, Focusable {
	private readonly tui: Screen;
	private readonly theme: Paint;
	private readonly keys: Keys;
	private readonly actions: ChatActions;
	private readonly title: string;
	private readonly close: () => void;
	private readonly input = new Input({ prompt: "" });
	private chat: Chat;
	private places: Place[] = [];
	private at = 1;
	/** Where the keys go: the channels, the open channel's messages, or one message's thread. */
	private side: "channels" | "messages" | "thread" = "channels";
	/** The message picked in the open channel. */
	private message = 0;
	/** What is picked in the open thread: 0 is the message it hangs under, then its replies. */
	private reply = 0;
	/** What the last action could not do, shown until the next key. */
	private note = "";
	/** Which of the names offered for the tag being typed is picked. */
	private offer = 0;

	constructor(tui: Screen, theme: Paint, keys: Keys, actions: ChatActions, title: string, close: () => void) {
		this.tui = tui;
		this.theme = theme;
		this.keys = keys;
		this.actions = actions;
		this.title = title;
		this.close = close;
		this.chat = actions.read();
		this.refresh();
		// Open on what waits for me, if anything does.
		const now = Date.now();
		const waiting = this.chat.threads.find((thread) => thread.task && this.chat.state(thread, now) === "blocked");
		const place = waiting ? this.places.findIndex((row) => "channel" in row && row.channel === waiting.channel) : -1;
		if (waiting && place !== -1) {
			this.at = place;
			this.side = "messages";
			this.message = this.stream().indexOf(waiting);
		}
	}

	get focused(): boolean {
		return this.input.focused;
	}

	set focused(value: boolean) {
		this.input.focused = value;
	}

	private get place(): Place {
		return this.places[this.at] ?? { channel: MAIN };
	}

	/** The open channel's messages and tasks, oldest first. */
	private stream(): Thread[] {
		const place = this.place;
		return "channel" in place ? this.chat.threads.filter((thread) => !thread.dm && thread.channel === place.channel) : [];
	}

	/** The thread that is open: a direct message, or the message opened in a channel. What is typed goes there. */
	private open(): Thread | undefined {
		const place = this.place;
		if ("dm" in place) return place.dm;
		return this.side === "thread" ? this.stream()[this.message] : undefined;
	}

	/** Take the chat as it is now, keeping what is open. */
	refresh(): void {
		const was = this.place;
		const picked = this.stream()[this.message]?.id;
		// On the newest reply, stay on the newest as more arrive.
		const newest = this.reply >= (this.open()?.replies.length ?? 0);
		this.chat = this.actions.read();
		const dms = this.chat.threads.filter((thread) => thread.dm);
		this.places = [{ head: "Channels" }, ...[MAIN, ...this.chat.channels.keys()].map((channel) => ({ channel })), ...(dms.length ? [{ head: "" }, { head: "Direct messages" }, ...dms.map((dm) => ({ dm }))] : [])];
		const found = this.places.findIndex((row) => ("channel" in row && "channel" in was && row.channel === was.channel) || ("dm" in row && "dm" in was && row.dm.id === was.dm.id));
		this.at = found === -1 ? 1 : found;
		// The picked message stays picked while others arrive; with none picked, the newest is.
		const stream = this.stream();
		const still = stream.findIndex((thread) => thread.id === picked);
		this.message = still === -1 ? Math.max(0, stream.length - 1) : still;
		const replies = this.open()?.replies.length ?? 0;
		this.reply = newest ? replies : Math.min(this.reply, replies);
		this.tui.requestRender();
	}

	invalidate(): void {
		this.input.invalidate();
	}

	// ── drawing ─────────────────────────────────────────────────────────────

	/** A name's colour: mine, main's, and one per agent in the order they were started. */
	private colorOf(name: string): string {
		if (name === "you") return "syntaxKeyword";
		if (name === MAIN) return "accent";
		const index = [...this.chat.agents.keys()].indexOf(name);
		return NAME_COLORS[(index === -1 ? name.length : index) % NAME_COLORS.length]!;
	}

	/** A square in a colour with a letter or a mark in it, in front of who said something. */
	private badge(color: string, letter: string): string {
		return this.theme.inverse(this.theme.fg(color, this.theme.bold(` ${letter} `)));
	}

	/** Text wrapped under a name: four columns in, tags in the colour of links. */
	private body(text: string, width: number): string[] {
		const tagged = text.replace(/(^|[\s(])@([a-z0-9_-]+)/gi, (_match, before: string, name: string) => `${before}${this.theme.fg("mdLink", `@${name}`)}`);
		return tagged.split("\n").flatMap((line) => (line.trim() ? wrapTextWithAnsi(line, Math.max(1, width - 4)).map((part) => `    ${part}`) : []));
	}

	/** One thing said, as a block: who and when, then all of it. A report opens with its outcome, set apart. */
	private said(one: Said, width: number, report = false): string[] {
		const { theme } = this;
		const head = this.who(one.by, one.at);
		const outcome = report ? /^Outcome:\s*(\w+)\s*\n?/i.exec(one.text.trimStart()) : null;
		if (!outcome) return [head, ...this.body(one.text, width)];
		const failed = outcome[1]!.toLowerCase() === "failed";
		return [head, `    ${theme.fg(failed ? "error" : "success", `${failed ? "✗" : "✓"} ${outcome[1]!.toLowerCase()}`)}`, ...this.body(one.text.trimStart().slice(outcome[0].length), width)];
	}

	/** The line that says who said something, and when. */
	private who(by: string, at: number): string {
		const name = nameOf(by);
		const color = this.colorOf(name);
		return `${this.badge(color, name.charAt(0).toUpperCase())} ${this.theme.bold(this.theme.fg(color, name))}  ${this.theme.fg("dim", clock(at))}`;
	}

	/** A task, as what its author said: under their name, the task with its mark in a square, then where it stands and through whom. */
	private card(thread: Thread, width: number, now: number): string[] {
		const { theme } = this;
		const state = this.chat.state(thread, now);
		const [mark, color] = MARK[state];
		const through = thread.settledBy ? ` by ${nameOf(thread.settledBy)}` : "";
		const stands =
			state === "blocked"
				? theme.fg("warning", "waits for you") + (thread.options.length ? theme.fg("dim", `  ${thread.options.map((option, i) => `${i + 1} ${option}`).join("   ")}`) : "")
				: state === "claimed"
					? theme.fg("dim", `${nameOf(thread.holder ?? "someone")} is on it`)
					: theme.fg(state === "failed" ? "error" : "dim", state === "completed" || state === "failed" ? `${state}${through}` : thread.to.length ? `for ${thread.to.join(", ")}` : "open");
		const lines = [this.who(thread.by, thread.at), `    ${this.badge(color, mark)} ${theme.bold(thread.title)}  ${theme.fg("dim", `#${thread.id}`)}`, `        ${stands}`];
		if (thread.outcome && (state === "blocked" || state === "completed" || state === "failed")) lines.push(...this.body(thread.outcome, width - 4).map((line) => `    ${line}`));
		if (thread.choice) lines.push(`        ${theme.fg("dim", `decided: ${thread.choice}`)}`);
		return lines;
	}

	/** A message or task of the channel, as a block with what hangs under it: how many replies. */
	private block(thread: Thread, width: number, now: number): string[] {
		const lines = thread.task ? this.card(thread, width, now) : this.said(thread, width, thread.report);
		const replies = thread.replies.length;
		return replies ? [...lines, `    ${this.theme.fg("mdLink", `↳ ${replies} ${replies === 1 ? "reply" : "replies"}`)}`] : lines;
	}

	/** Blocks one under the other, as many lines as there is room for: their end, or with one picked, that one lit and in view. */
	private blocks(blocks: string[][], picked: number | undefined, width: number, room: number): string[] {
		const lines: string[] = [];
		let from = 0;
		let to = 0;
		blocks.forEach((block, i) => {
			const on = i === picked;
			if (on) from = lines.length;
			lines.push(...(on ? block.map((line) => this.theme.bg("selectedBg", truncateToWidth(line, width, "…", true))) : block), "");
			if (on) to = lines.length - 1;
		});
		// The end, or as much further back as the picked block needs.
		const first = picked === undefined ? Math.max(0, lines.length - room) : Math.max(0, Math.min(from, Math.max(to - room, lines.length - room)));
		return lines.slice(first, first + room);
	}

	/** The open channel's messages and tasks, the newest at the bottom. */
	private streamLines(width: number, room: number, now: number): string[] {
		const stream = this.stream();
		if (!stream.length) return [this.theme.fg("dim", "    Nothing here yet.")];
		return this.blocks(stream.map((thread) => this.block(thread, width, now)), this.side === "channels" ? undefined : this.message, width, room);
	}

	/** A thread in full: the message or the task, then every reply, each one to be picked like a message of a channel. */
	private threadLines(thread: Thread, width: number, room: number, now: number): string[] {
		const root = thread.task ? [...this.card(thread, width, now), ...this.body(thread.text, width)] : this.said(thread, width, thread.report);
		return this.blocks([root, ...thread.replies.map((reply) => this.said(reply, width))], this.side === "thread" ? this.reply : undefined, width, room);
	}

	/** The box I write in: its label on the top edge, lit while it is where my typing goes. */
	private box(label: string, width: number, active: boolean): string[] {
		const { theme } = this;
		const edge = (text: string) => theme.fg(active ? "accent" : "borderMuted", text);
		const top = truncateToWidth(`─ ${label} `, Math.max(0, width - 2), "");
		const inside = active ? (this.input.render(Math.max(1, width - 4))[0] ?? "") : "";
		return [edge(`╭${top}${"─".repeat(Math.max(0, width - 2 - visibleWidth(top)))}╮`), `${edge("│")} ${truncateToWidth(inside, Math.max(0, width - 4), "", true)} ${edge("│")}`, edge(`╰${"─".repeat(Math.max(0, width - 2))}╯`)];
	}

	/** A column: its heading, its lines, then what stands at its foot. */
	private column(head: string, lines: string[], foot: string[], width: number, height: number): string[] {
		const room = Math.max(0, height - 2 - foot.length);
		const shown = lines.slice(0, room);
		return [head, "", ...shown, ...Array.from({ length: room - shown.length }, () => ""), ...foot].map((line) => truncateToWidth(line, width, "…", true));
	}

	/**
	 * The names the tag being typed can become: everyone, then the open channel's members, then the other
	 * agents and the channels. None when the last word is not a tag, or is already the only name it can be.
	 */
	private offers(): string[] {
		const tag = /(?:^|\s)@([a-z0-9_-]*)$/i.exec(this.input.getValue())?.[1]?.toLowerCase();
		if (tag === undefined) return [];
		const place = this.place;
		const channel = this.open()?.channel || ("channel" in place ? place.channel : MAIN);
		const running = [...this.chat.agents.values()].filter((agent) => !agent.gone).map((agent) => agent.name);
		const names = [...new Set([EVERYONE, ...this.chat.members(channel), ...running, ...this.chat.channels.keys()])].filter((name) => name !== "you" && name.startsWith(tag));
		return names.length === 1 && names[0] === tag ? [] : names;
	}

	/** Finish the tag being typed as the picked name, by typing the rest of it: the cursor stays where typing leaves it. */
	private take(name: string): void {
		const typed = /@([a-z0-9_-]*)$/i.exec(this.input.getValue())?.[1] ?? "";
		for (const letter of `${name.slice(typed.length)} `) this.input.handleInput(letter);
		this.offer = 0;
	}

	render(width: number): string[] {
		const { theme } = this;
		const now = Date.now();
		const height = Math.max(10, this.tui.terminal.rows);
		const place = this.place;
		const thread = this.open();
		const rule = theme.fg("borderMuted", " │ ");
		const left = Math.max(16, Math.min(24, Math.floor(width * 0.2)));

		// The left column: the project, then the places, the open one lit.
		const rows = this.places.map((row, i) => {
			const on = i === this.at;
			let line: string;
			if ("head" in row) line = theme.fg("dim", row.head);
			else if ("dm" in row) line = `  ${membersOf(row.dm).filter((name) => name !== "you").join(", ")}`;
			else {
				const waiting = this.chat.threads.filter((one) => one.task && one.channel === row.channel && this.chat.state(one, now) === "blocked").length;
				line = `  ${theme.fg("dim", "#")} ${row.channel}${waiting ? `  ${theme.fg("warning", `⚑ ${waiting}`)}` : ""}`;
			}
			return on ? theme.bg("selectedBg", truncateToWidth(theme.bold(line), left, "…", true)) : line;
		});
		const first = Math.max(0, Math.min(this.at - Math.floor((height - 2) / 2), rows.length - (height - 2)));
		const sidebar = this.column(theme.bold(this.title), rows.slice(first), [], left, height);

		// The names offered for a tag stand above the box that is being written in.
		const offers = this.offers();
		this.offer = Math.max(0, Math.min(this.offer, offers.length - 1));
		const offered = offers.length ? [`  ${offers.map((name, i) => (i === this.offer ? theme.bold(theme.fg("accent", `@${name}`)) : theme.fg("dim", `@${name}`))).join("  ")}`] : [];
		const failed = this.note ? [`  ${theme.fg("error", this.note.split("\n")[0] ?? "")}`] : [];

		const rest = width - left - 3;
		const channel = "channel" in place ? place.channel : "";
		const beside = thread && channel && width >= THREE_COLUMNS;
		// A direct message, or a thread with no room beside its channel, takes the middle.
		if (thread && !beside) {
			const head = thread.dm ? theme.bold(membersOf(thread).filter((name) => name !== "you").join(", ")) : `${theme.bold("Thread")}  ${theme.fg("dim", `# ${thread.channel}`)}`;
			const foot = [...failed, ...offered, ...this.box(thread.dm ? "Message" : "Reply", rest, true)];
			const middle = this.column(head, this.threadLines(thread, rest, Math.max(1, height - 2 - foot.length), now), foot, rest, height);
			return sidebar.map((line, i) => `${line}${rule}${middle[i]}`);
		}
		const mid = beside ? Math.floor((rest - 3) * 0.56) : rest;
		const middleFoot = [...(beside ? [] : [...failed, ...offered]), ...this.box(`Message #${channel}`, mid, !beside)];
		const middle = this.column(theme.bold(`# ${channel}`), this.streamLines(mid, Math.max(1, height - 2 - middleFoot.length), now), middleFoot, mid, height);
		if (!beside || !thread) return sidebar.map((line, i) => `${line}${rule}${middle[i]}`);
		const right = rest - 3 - mid;
		const foot = [...failed, ...offered, ...this.box("Reply", right, true)];
		const beside_ = this.column(`${theme.bold("Thread")}  ${theme.fg("dim", `# ${channel}`)}`, this.threadLines(thread, right, Math.max(1, height - 2 - foot.length), now), foot, right, height);
		return sidebar.map((line, i) => `${line}${rule}${middle[i]}${rule}${beside_[i]}`);
	}

	// ── keys ────────────────────────────────────────────────────────────────

	/** Do something to the chat. It shows in the chat itself; only what could not be done is said. */
	private run(action: () => string): void {
		try {
			action();
		} catch (error) {
			this.note = error instanceof Error ? error.message : String(error);
		}
		this.refresh();
	}

	/** Go into the open place: a direct message is its thread; a channel is its messages, on the task that waits for me or the newest. */
	private enter(): void {
		if ("dm" in this.place) {
			this.side = "thread";
			this.reply = this.place.dm.replies.length;
			return;
		}
		const stream = this.stream();
		if (!stream.length) return;
		const now = Date.now();
		const waiting = stream.findIndex((thread) => thread.task && this.chat.state(thread, now) === "blocked");
		this.message = waiting === -1 ? stream.length - 1 : waiting;
		this.side = "messages";
	}

	/** Say what is typed: in a thread it is a reply; anywhere else, a new message in the open channel. */
	private send(): void {
		const typed = this.input.getValue().trim();
		if (!typed) return;
		const place = this.place;
		const thread = this.open();
		this.input.setValue("");
		this.run(() => this.actions.say(typed, thread?.id, thread || !("channel" in place) ? undefined : place.channel));
		// What I said is the newest: it is what is picked now.
		if (thread) this.reply = this.open()?.replies.length ?? 0;
		else this.message = Math.max(0, this.stream().length - 1);
	}

	handleInput(data: string): void {
		const cancel = this.keys.matches(data, "tui.select.cancel");
		const confirm = this.keys.matches(data, "tui.select.confirm");
		const typed = this.input.getValue().trim();
		const place = this.place;
		this.note = "";
		// While names are offered for a tag, the keys that move pick among them, and enter or tab takes one.
		const offers = this.offers();
		if (offers.length && (confirm || matchesKey(data, "tab") || this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.down"))) {
			if (confirm || matchesKey(data, "tab")) this.take(offers[this.offer] ?? offers[0]!);
			else this.offer = (this.offer + (this.keys.matches(data, "tui.select.up") ? -1 : 1) + offers.length) % offers.length;
			this.tui.requestRender();
			return;
		}
		if (cancel && this.side === "channels") return this.close();
		const thread = this.open();
		const state = thread?.task ? this.chat.state(thread, Date.now()) : undefined;
		const up = this.keys.matches(data, "tui.select.up");
		const down = this.keys.matches(data, "tui.select.down");
		if (cancel || matchesKey(data, "ctrl+h")) {
			// Out: from a thread to its channel's messages, from there (or a direct message) to the channels.
			if (this.side !== "channels") this.side = this.side === "thread" && "channel" in place ? "messages" : "channels";
		} else if (confirm && typed) {
			this.send();
		} else if (thread && state === "blocked" && confirm && !thread.options.length) {
			this.run(() => this.actions.unblock(thread.id));
		} else if (confirm || matchesKey(data, "ctrl+l") || matchesKey(data, "tab")) {
			// In: a channel's messages, then the picked message's thread.
			if (this.side === "channels") this.enter();
			else if (this.side === "messages" && this.stream()[this.message]) {
				this.side = "thread";
				this.reply = this.stream()[this.message]!.replies.length;
			}
		} else if (up || down) {
			const step = up ? -1 : 1;
			if (this.side === "channels") {
				// To the next place that is not a heading; at either end, stay.
				let next = this.at + step;
				while (this.places[next] && "head" in this.places[next]!) next += step;
				if (this.places[next]) this.at = next;
				this.message = Math.max(0, this.stream().length - 1);
			} else if (this.side === "messages") {
				this.message = Math.max(0, Math.min(this.stream().length - 1, this.message + step));
			} else {
				this.reply = Math.max(0, Math.min(thread?.replies.length ?? 0, this.reply + step));
			}
		} else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) {
			// A handful at a time, among the replies of a thread or the messages of a channel.
			const jump = matchesKey(data, "pageUp") ? -5 : 5;
			if (this.side === "thread") this.reply = Math.max(0, Math.min(thread?.replies.length ?? 0, this.reply + jump));
			else if (this.side === "messages") this.message = Math.max(0, Math.min(this.stream().length - 1, this.message + jump));
		} else if (thread && state && isOpen(state) && matchesKey(data, "ctrl+x")) {
			this.run(() => this.actions.cancel(thread.id));
		} else if (thread && state && !isOpen(state) && matchesKey(data, "ctrl+r")) {
			this.run(() => this.actions.reopen(thread.id));
		} else if (thread && state === "blocked" && !typed && /^[1-9]$/.test(data) && thread.options[Number(data) - 1]) {
			this.run(() => this.actions.unblock(thread.id, thread.options[Number(data) - 1]));
		} else {
			this.input.handleInput(data);
		}
		this.tui.requestRender();
	}
}
