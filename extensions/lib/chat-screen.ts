// The chat as a screen of its own in pi: the threads on the left, the open one on the
// right, and a line to write in. chat.ts opens it for /chat over the whole terminal.
//
//   up, down        another thread (the first row is a new message in the room)
//   page up, down   further back in the open thread
//   enter           say what is typed: in the room, or as a reply on the open thread;
//                   with nothing typed on a task that waits for approval, approve it
//   1-9             with nothing typed on a task that asks for a decision, decide it
//   ctrl+x, ctrl+r  cancel an open task, reopen a finished one
//   escape          close
//
// Tags in what I type decide who is told, as for the agents: @parser, @everyone.

import { type Component, type Focusable, Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Chat, EVERYONE, isOpen, membersOf, orderedTasks, type State, type Thread } from "./chat.ts";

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
	say(text: string, id?: number): string;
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

export class ChatScreen implements Component, Focusable {
	private readonly tui: Screen;
	private readonly theme: Paint;
	private readonly keys: Keys;
	private readonly actions: ChatActions;
	private readonly title: string;
	private readonly close: () => void;
	private readonly input = new Input({ prompt: "› " });
	private chat: Chat;
	/** The rows of the left column: undefined is the new message, then tasks, then messages, newest first. */
	private rows: (Thread | undefined)[] = [undefined];
	private at = 0;
	/** How many lines the open thread is scrolled back from its end. */
	private back = 0;
	/** What the last action said, shown until the next key. */
	private note = "";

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
		const waiting = this.rows.findIndex((thread) => thread?.task && this.chat.state(thread, Date.now()) === "blocked");
		if (waiting > 0) this.at = waiting;
	}

	get focused(): boolean {
		return this.input.focused;
	}

	set focused(value: boolean) {
		this.input.focused = value;
	}

	/** Take the chat as it is now, keeping the open thread open. */
	refresh(): void {
		const open = this.rows[this.at]?.id;
		this.chat = this.actions.read();
		this.rows = [undefined, ...orderedTasks(this.chat, Date.now()), ...this.chat.threads.filter((thread) => !thread.task).reverse()];
		const found = open === undefined ? -1 : this.rows.findIndex((thread) => thread?.id === open);
		this.at = found === -1 ? Math.min(this.at, open === undefined ? 0 : this.rows.length - 1) : found;
		this.tui.requestRender();
	}

	invalidate(): void {
		this.input.invalidate();
	}

	// ── drawing ─────────────────────────────────────────────────────────────

	private rowLine(thread: Thread | undefined, now: number): string {
		const { theme } = this;
		if (!thread) return `${theme.fg("accent", "+")} new message`;
		const replies = thread.replies.length ? theme.fg("dim", ` ${thread.replies.length}`) : "";
		if (thread.task) {
			const state = this.chat.state(thread, now);
			const [mark, color] = MARK[state];
			return `${theme.fg(color, mark)} ${theme.fg(isOpen(state) ? "text" : "dim", `#${thread.id} ${thread.title}`)}${replies}`;
		}
		if (thread.dm) return `${theme.fg("accent", "dm")} ${membersOf(thread).join(", ")}${replies}`;
		return `${theme.fg("dim", `#${thread.id}`)} ${thread.report ? theme.fg("dim", "report ") : ""}${thread.by.split("@")[0]}${theme.fg("dim", ":")} ${firstLine(thread.text)}${replies}`;
	}

	/** The open thread in full, wrapped to the right column. */
	private threadLines(thread: Thread | undefined, width: number, now: number): string[] {
		const { theme } = this;
		const wrap = (text: string) => text.split("\n").flatMap((line) => (line ? wrapTextWithAnsi(line, Math.max(1, width - 1)).map((part) => ` ${part}`) : [""]));
		const said = (by: string, text: string) => [theme.bold(theme.fg(by === "you" ? "accent" : "text", by)), ...wrap(text), ""];
		if (!thread) {
			const agents = [...this.chat.agents.values()].filter((agent) => !agent.gone).map((agent) => `@${agent.name}`);
			return [
				theme.bold("A new message in the room"),
				"",
				...wrap("Everyone can read it. Who is told about it now is up to the tags you put in it; without a tag, nobody is."),
				"",
				theme.fg("dim", ` ${[...agents, `@${EVERYONE}`].join("  ")}`),
			];
		}
		if (thread.dm) return [theme.bold(`#${thread.id} direct messages of ${membersOf(thread).join(", ")}`), "", ...said(thread.by, thread.text), ...thread.replies.flatMap((reply) => said(reply.by, reply.text))];
		const to = thread.to.length ? ` · to ${thread.to.join(", ")}` : "";
		const lines: string[] = [];
		if (thread.task) {
			const state = this.chat.state(thread, now);
			lines.push(theme.bold(`#${thread.id} ${thread.title}`));
			lines.push(`${theme.fg(MARK[state][1], state)}${theme.fg("dim", `${state === "claimed" ? ` by ${thread.holder ?? "someone"}` : ""} · by ${thread.by}${to}`)}`);
			if (state === "blocked") {
				lines.push("", ...wrap(thread.outcome));
				if (thread.options.length) lines.push(` ${thread.options.map((option, i) => `${theme.fg("warning", String(i + 1))} ${option}`).join("   ")}`);
			} else if (thread.outcome && (state === "completed" || state === "failed")) {
				lines.push("", ...wrap(`${state === "completed" ? "Result" : "Reason"}: ${thread.outcome}`));
			}
			if (thread.choice) lines.push("", ...wrap(`Decided: ${thread.choice}`));
			lines.push("");
			if (thread.text) lines.push(...wrap(thread.text), "");
		} else {
			lines.push(theme.bold(`#${thread.id} ${thread.report ? "report" : "message"}`) + theme.fg("dim", ` · by ${thread.by}${to}`), "", ...wrap(thread.text), "");
		}
		return [...lines, ...thread.replies.flatMap((reply) => said(reply.by, reply.text))];
	}

	private hint(thread: Thread | undefined, now: number): string {
		if (!thread) return "enter says it in the room · @name or @everyone tells them";
		if (thread.dm) return "enter writes to its members";
		if (!thread.task) return "enter replies · @name or @everyone tells them";
		const state = this.chat.state(thread, now);
		if (state === "blocked") return `${thread.options.length ? "1-9 decides" : "enter with nothing typed approves"} · ctrl+x cancels the task`;
		return isOpen(state) ? "enter replies · ctrl+x cancels the task" : `enter replies${state === "canceled" || state === "failed" ? " · ctrl+r reopens" : ""}`;
	}

	render(width: number): string[] {
		const { theme } = this;
		const now = Date.now();
		const pad = (line: string, to: number) => truncateToWidth(line, to, "…", true);
		const height = Math.max(8, this.tui.terminal.rows);
		const body = height - 4;
		const left = Math.max(16, Math.min(44, Math.floor(width * 0.36), width - 24));
		const right = Math.max(1, width - left - 3);
		const selected = this.rows[this.at];

		// The left column, scrolled so the open row is in view.
		const first = Math.max(0, Math.min(this.at - Math.floor(body / 2), this.rows.length - body));
		const list = this.rows.slice(first, first + body).map((thread, i) => {
			const on = first + i === this.at;
			return `${on ? theme.fg("accent", "▌") : " "}${on ? theme.bold(this.rowLine(thread, now)) : this.rowLine(thread, now)}`;
		});

		// The right column: the end of the thread, or further back.
		const all = this.threadLines(selected, right, now);
		this.back = Math.max(0, Math.min(this.back, all.length - body));
		const end = all.length - this.back;
		const shown = all.slice(Math.max(0, end - body), end);

		const keys = theme.fg("dim", "↑↓ threads · pgup pgdn scroll · esc close");
		const name = theme.bold(theme.fg("accent", `Chat of ${this.title}`));
		const gap = Math.max(1, width - visibleWidth(name) - visibleWidth(keys));
		const lines = [pad(`${name}${" ".repeat(gap)}${keys}`, width), pad(theme.fg("borderMuted", "─".repeat(width)), width)];
		for (let i = 0; i < body; i++) lines.push(`${pad(list[i] ?? "", left)}${theme.fg("borderMuted", " │ ")}${pad(shown[i] ?? "", right)}`);
		lines.push(pad(this.note ? theme.fg("accent", this.note.split("\n")[0] ?? "") : theme.fg("dim", this.hint(selected, now)), width));
		lines.push(pad(this.input.render(width)[0] ?? "", width));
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

	handleInput(data: string): void {
		if (this.keys.matches(data, "tui.select.cancel")) return this.close();
		const selected = this.rows[this.at];
		const state = selected?.task ? this.chat.state(selected, Date.now()) : undefined;
		const typed = this.input.getValue().trim();
		this.note = "";
		if (this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.down")) {
			this.at = Math.max(0, Math.min(this.rows.length - 1, this.at + (this.keys.matches(data, "tui.select.up") ? -1 : 1)));
			this.back = 0;
		} else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) {
			const page = Math.max(1, Math.floor((this.tui.terminal.rows - 4) / 2));
			this.back = Math.max(0, this.back + (matchesKey(data, "pageUp") ? page : -page));
		} else if (this.keys.matches(data, "tui.select.confirm")) {
			if (typed) {
				this.input.setValue("");
				this.run(() => this.actions.say(typed, selected?.id));
			} else if (selected && state === "blocked" && !selected.options.length) {
				this.run(() => this.actions.unblock(selected.id));
			}
		} else if (selected && state && isOpen(state) && matchesKey(data, "ctrl+x")) {
			this.run(() => this.actions.cancel(selected.id));
		} else if (selected && state && !isOpen(state) && matchesKey(data, "ctrl+r")) {
			this.run(() => this.actions.reopen(selected.id));
		} else if (selected && state === "blocked" && !typed && /^[1-9]$/.test(data) && selected.options[Number(data) - 1]) {
			this.run(() => this.actions.unblock(selected.id, selected.options[Number(data) - 1]));
		} else {
			this.input.handleInput(data);
		}
		this.tui.requestRender();
	}
}
