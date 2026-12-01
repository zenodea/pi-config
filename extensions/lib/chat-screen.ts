// The chat as a screen of its own in pi, laid out the way Slack is: the channels and direct
// messages on the left, the open channel's messages on the right, and a message's thread
// in place of them when it is opened. chat.ts opens it for /chat over the whole terminal.
//
// Its keys are vim's, as in my prompt: I move until I press i, and then I write.
//
//   j, k            another channel; in a channel, another message; in a thread, scroll
//   l, enter        in: the channel's messages, then the picked message's thread
//   h               back out: thread, messages, channels
//   i               write: in the open channel, or as a reply in the open thread. enter
//                   says it, escape leaves writing
//   enter           in the thread of a task that waits for approval: approve it
//   1-9             in the thread of a task that asks for a decision: decide it
//   ctrl+x, ctrl+r  in a task's thread: cancel it, reopen it
//   escape          back out like h, and from the channels, close. q closes too
//
// The arrows and tab move as well. Tags in what I write decide who is told, as for the
// agents: @parser, @everyone.

import { type Component, type Focusable, Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { receipt } from "./chat-act.ts";
import { type Chat, isOpen, MAIN, membersOf, nameOf, type State, type Thread } from "./chat.ts";

export interface Paint {
	fg(color: any, text: string): string;
	bold(text: string): string;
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
	ready: ["○", "text"],
	waiting: ["○", "dim"],
	completed: ["✓", "success"],
	failed: ["✗", "error"],
	canceled: ["–", "dim"],
};

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";

/** A row of the left column: a heading, a channel, or a direct message. Headings are passed over. */
type Place = { head: string } | { channel: string } | { dm: Thread };

export class ChatScreen implements Component, Focusable {
	private readonly tui: Screen;
	private readonly theme: Paint;
	private readonly keys: Keys;
	private readonly actions: ChatActions;
	private readonly title: string;
	private readonly close: () => void;
	private readonly input = new Input({ prompt: "› " });
	private chat: Chat;
	private places: Place[] = [];
	private at = 1;
	/** Where the keys go: the channels, the open channel's messages, or one message's thread. */
	private side: "channels" | "messages" | "thread" = "channels";
	/** The message picked in the open channel. */
	private message = 0;
	/** How many lines the open thread is scrolled back from its end. */
	private back = 0;
	/** What the last action said, shown until the next key. */
	private note = "";
	/** Whether keys are typed into the line at the bottom, or move. */
	private writing = false;
	private isFocused = false;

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
		return this.isFocused;
	}

	set focused(value: boolean) {
		this.isFocused = value;
		this.input.focused = value && this.writing;
	}

	private write(on: boolean): void {
		this.writing = on;
		this.input.focused = this.isFocused && on;
	}

	private get place(): Place {
		return this.places[this.at] ?? { channel: MAIN };
	}

	/** The open channel's messages and tasks, oldest first. */
	private stream(): Thread[] {
		const place = this.place;
		return "channel" in place ? this.chat.threads.filter((thread) => !thread.dm && thread.channel === place.channel) : [];
	}

	/** The thread the right side shows in full: a direct message, or the message opened in a channel. */
	private open(): Thread | undefined {
		const place = this.place;
		if ("dm" in place) return place.dm;
		return this.side === "thread" ? this.stream()[this.message] : undefined;
	}

	/** Take the chat as it is now, keeping what is open. */
	refresh(): void {
		const was = this.place;
		const picked = this.stream()[this.message]?.id;
		this.chat = this.actions.read();
		const dms = this.chat.threads.filter((thread) => thread.dm);
		this.places = [{ head: "Channels" }, ...[MAIN, ...this.chat.channels.keys()].map((channel) => ({ channel })), ...(dms.length ? [{ head: "" }, { head: "Direct messages" }, ...dms.map((dm) => ({ dm }))] : [])];
		const found = this.places.findIndex((row) => ("channel" in row && "channel" in was && row.channel === was.channel) || ("dm" in row && "dm" in was && row.dm.id === was.dm.id));
		this.at = found === -1 ? 1 : found;
		// The picked message stays picked while others arrive; with none picked, the newest is.
		const stream = this.stream();
		const still = stream.findIndex((thread) => thread.id === picked);
		this.message = still === -1 ? Math.max(0, stream.length - 1) : still;
		this.tui.requestRender();
	}

	invalidate(): void {
		this.input.invalidate();
	}

	// ── drawing ─────────────────────────────────────────────────────────────

	private placeLine(row: Place, now: number): string {
		const { theme } = this;
		if ("head" in row) return theme.fg("dim", row.head);
		if ("dm" in row) return `  ${membersOf(row.dm).join(", ")}`;
		const waiting = this.chat.threads.filter((thread) => thread.task && thread.channel === row.channel && this.chat.state(thread, now) === "blocked").length;
		return `${theme.fg("dim", "#")} ${row.channel}${waiting ? theme.fg("warning", `  ⚑ ${waiting}`) : ""}`;
	}

	/** A message of the open channel, on one line. */
	private messageLine(thread: Thread, now: number): string {
		const { theme } = this;
		const replies = thread.replies.length ? theme.fg("dim", `  · ${thread.replies.length} ${thread.replies.length === 1 ? "reply" : "replies"}`) : "";
		if (thread.report) {
			// A report opens with its outcome: show that, then how the rest begins.
			const [first, ...rest] = thread.text.trim().split("\n");
			const outcome = /^Outcome:\s*(\w+)/i.exec(first ?? "")?.[1];
			return `${theme.bold(nameOf(thread.by))}  ${theme.fg(outcome === "failed" ? "error" : "dim", `report · ${outcome ? `${outcome} · ` : ""}`)}${firstLine(outcome ? rest.join("\n") : thread.text)}${replies}`;
		}
		if (!thread.task) return `${theme.bold(nameOf(thread.by))}  ${firstLine(thread.text)}${replies}`;
		const state = this.chat.state(thread, now);
		const [mark, color] = MARK[state];
		const note = state === "blocked" ? (thread.options.length ? thread.options.join(" / ") : "waits for your approval") : state === "claimed" ? nameOf(thread.holder ?? "") : isOpen(state) ? "" : state;
		return `${theme.fg(color, mark)} ${theme.fg(isOpen(state) ? "text" : "dim", `#${thread.id} ${thread.title}`)}${note ? theme.fg(state === "blocked" ? "warning" : "dim", `  ${note}`) : ""}${replies}`;
	}

	/** The open channel: its name, then its messages with the picked one marked, the newest at the bottom. */
	private streamLines(width: number, rows: number, now: number): string[] {
		const { theme } = this;
		const place = this.place;
		const stream = this.stream();
		const head = [theme.bold(`# ${"channel" in place ? place.channel : ""}`), ""];
		if (!stream.length) return [...head, theme.fg("dim", "Nothing here yet.")];
		const room = Math.max(1, rows - head.length);
		const picking = this.side === "messages";
		const first = Math.max(0, Math.min(picking ? this.message - Math.floor(room / 2) : stream.length, stream.length - room));
		return [
			...head,
			...stream.slice(first, first + room).map((thread, i) => {
				const on = picking && first + i === this.message;
				return truncateToWidth(`${on ? theme.fg("accent", "▌") : " "}${this.messageLine(thread, now)}`, width, "…");
			}),
		];
	}

	/** A thread in full, wrapped to the right side: the message, where a task stands, and the replies. */
	private threadLines(thread: Thread, width: number, now: number): string[] {
		const { theme } = this;
		const wrap = (text: string) => text.split("\n").flatMap((line) => (line ? wrapTextWithAnsi(line, Math.max(1, width - 1)).map((part) => ` ${part}`) : [""]));
		// Who said it, with who has been told it so far.
		const said = (by: string, text: string, seq: number, to: string[]) => [theme.bold(theme.fg(by === "you" ? "accent" : "text", nameOf(by))) + theme.fg("dim", receipt(this.chat, seq, to)), ...wrap(text), ""];
		const replies = thread.replies.flatMap((reply) => said(reply.by, reply.text, reply.seq, reply.to));
		if (thread.dm) return [theme.bold(membersOf(thread).join(", ")), "", ...said(thread.by, thread.text, thread.seq, thread.to), ...replies];
		const where = theme.fg("dim", `# ${thread.channel}  ›  thread`);
		if (!thread.task) return [where, "", ...said(thread.by, thread.text, thread.seq, thread.to), ...replies];
		const state = this.chat.state(thread, now);
		const lines = [where, "", theme.bold(`#${thread.id} ${thread.title}`), `${theme.fg(MARK[state][1], state)}${theme.fg("dim", `${state === "claimed" ? ` by ${nameOf(thread.holder ?? "someone")}` : ""} · from ${nameOf(thread.by)}`)}`];
		if (state === "blocked") {
			lines.push("", ...wrap(thread.outcome));
			if (thread.options.length) lines.push(` ${thread.options.map((option, i) => `${theme.fg("warning", String(i + 1))} ${option}`).join("   ")}`);
		} else if (thread.outcome && (state === "completed" || state === "failed")) {
			lines.push("", ...wrap(`${state === "completed" ? "Result" : "Reason"}: ${thread.outcome}`));
		}
		if (thread.choice) lines.push("", ...wrap(`Decided: ${thread.choice}`));
		lines.push("");
		if (thread.text) lines.push(...wrap(thread.text), "");
		return [...lines, ...replies];
	}

	private hint(now: number): string {
		const place = this.place;
		const thread = this.open();
		const where = thread ? (thread.dm ? "to them" : "a reply") : `in #${"channel" in place ? place.channel : MAIN}`;
		if (this.writing) return `enter says it ${where} · @name or @everyone tells them · esc stops writing`;
		if (!thread) return this.side === "messages" ? `j k messages · l thread · h back · i write ${where}` : `j k channels · l in · i write ${where} · q close`;
		const state = thread.task ? this.chat.state(thread, now) : undefined;
		const task = state === "blocked" ? (thread.options.length ? "1-9 decides · " : "enter approves · ") : "";
		const more = state && isOpen(state) ? " · ctrl+x cancels the task" : state === "canceled" || state === "failed" ? " · ctrl+r reopens" : "";
		return `${task}h back · i write ${where} · j k scroll${more}`;
	}

	render(width: number): string[] {
		const { theme } = this;
		const now = Date.now();
		const pad = (line: string, to: number) => truncateToWidth(line, to, "…", true);
		const height = Math.max(8, this.tui.terminal.rows);
		const body = height - 4;
		const left = Math.max(14, Math.min(28, Math.floor(width * 0.24), width - 24));
		const right = Math.max(1, width - left - 3);

		// The left column, scrolled so the open place is in view; its marker is dim while the keys are elsewhere.
		const first = Math.max(0, Math.min(this.at - Math.floor(body / 2), this.places.length - body));
		const list = this.places.slice(first, first + body).map((row, i) => {
			const on = first + i === this.at;
			return `${on ? theme.fg(this.side === "channels" ? "accent" : "dim", "▌") : " "}${on ? theme.bold(this.placeLine(row, now)) : this.placeLine(row, now)}`;
		});

		// The right side: a thread in full (its end, or further back), or the open channel's messages.
		const thread = this.open();
		let shown: string[];
		if (thread) {
			const all = this.threadLines(thread, right, now);
			this.back = Math.max(0, Math.min(this.back, all.length - body));
			shown = all.slice(Math.max(0, all.length - this.back - body), all.length - this.back);
		} else {
			shown = this.streamLines(right, body, now);
		}

		const keys = theme.fg("dim", this.writing ? "writing" : "h j k l move · i write");
		const name = theme.bold(theme.fg("accent", `Chat of ${this.title}`));
		const lines = [pad(`${name}${" ".repeat(Math.max(1, width - visibleWidth(name) - visibleWidth(keys)))}${keys}`, width), pad(theme.fg("borderMuted", "─".repeat(width)), width)];
		for (let i = 0; i < body; i++) lines.push(`${pad(list[i] ?? "", left)}${theme.fg("borderMuted", " │ ")}${pad(shown[i] ?? "", right)}`);
		lines.push(pad(this.note ? theme.fg("accent", this.note.split("\n")[0] ?? "") : theme.fg("dim", this.hint(now)), width));
		// The line to write in: mine while I write, and otherwise what I left in it, dimmed.
		lines.push(pad(this.writing ? (this.input.render(width)[0] ?? "") : theme.fg("dim", `› ${this.input.getValue()}`), width));
		return lines;
	}

	// ── keys ────────────────────────────────────────────────────────────────

	private run(action: () => string): void {
		try {
			this.note = action();
		} catch (error) {
			this.note = error instanceof Error ? error.message : String(error);
		}
		this.back = 0;
		this.refresh();
	}

	/** Go into the open place: a direct message is its thread; a channel is its messages, on the task that waits for me or the newest. */
	private enter(): void {
		if ("dm" in this.place) {
			this.side = "thread";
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
		if (!thread) this.message = Math.max(0, this.stream().length - 1);
	}

	handleInput(data: string): void {
		const cancel = this.keys.matches(data, "tui.select.cancel");
		const confirm = this.keys.matches(data, "tui.select.confirm");
		this.note = "";
		if (this.writing) {
			if (cancel) this.write(false);
			else if (confirm) {
				this.send();
				this.write(false);
			} else this.input.handleInput(data);
			this.tui.requestRender();
			return;
		}
		const place = this.place;
		if ((cancel || data === "q") && this.side === "channels") return this.close();
		const thread = this.open();
		const state = thread?.task ? this.chat.state(thread, Date.now()) : undefined;
		const up = data === "k" || this.keys.matches(data, "tui.select.up");
		const down = data === "j" || this.keys.matches(data, "tui.select.down");
		if (cancel || data === "h" || matchesKey(data, "left")) {
			// Out: from a thread to its channel's messages, from there (or a direct message) to the channels.
			if (this.side !== "channels") this.side = this.side === "thread" && "channel" in place ? "messages" : "channels";
			this.back = 0;
		} else if (thread && state === "blocked" && confirm && !thread.options.length) {
			this.run(() => this.actions.unblock(thread.id));
		} else if (data === "l" || confirm || matchesKey(data, "right") || matchesKey(data, "tab")) {
			// In: a channel's messages, then the picked message's thread.
			if (this.side === "channels") this.enter();
			else if (this.side === "messages" && this.stream()[this.message]) {
				this.side = "thread";
				this.back = 0;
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
				this.back = Math.max(0, this.back - step);
			}
		} else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) {
			const page = Math.max(1, Math.floor((this.tui.terminal.rows - 4) / 2));
			this.back = Math.max(0, this.back + (matchesKey(data, "pageUp") ? page : -page));
		} else if (data === "i" || data === "a" || data === "o") {
			this.write(true);
		} else if (thread && state && isOpen(state) && matchesKey(data, "ctrl+x")) {
			this.run(() => this.actions.cancel(thread.id));
		} else if (thread && state && !isOpen(state) && matchesKey(data, "ctrl+r")) {
			this.run(() => this.actions.reopen(thread.id));
		} else if (thread && state === "blocked" && /^[1-9]$/.test(data) && thread.options[Number(data) - 1]) {
			this.run(() => this.actions.unblock(thread.id, thread.options[Number(data) - 1]));
		}
		this.tui.requestRender();
	}
}
