// The chat as a screen of its own in pi, laid out the way Slack is. chat.ts opens it for
// /chat over the whole terminal.
//
//   left     the channels, then the direct messages with me (a dot on what I have not read), then
//            a folded row for what agents say to each other directly, which opens when I go into it
//   middle   the open channel: each message a block, with who said it in their colour, when,
//            and all of what they said, as Markdown, with its picture under it when it has one;
//            a task is a card that says where it stands
//   right    a message's thread, when one is open and the terminal is wide enough for three
//            columns; in a narrower one the thread takes the middle
//
// What I type goes into the box at the bottom, once I am in a channel or a thread: among the
// channels there is no cursor and nothing to write in. The screen opens among the channels,
// on the one where something waits for me if there is one, and a click on a channel goes into it. The keys that move are the ones my lists use everywhere
// else, and nothing on the screen explains them:
//
//   ctrl+j, ctrl+k  another channel; in a channel, another message; in a thread, another reply.
//                   Nothing is picked to begin with, and the newest is in view: up picks the
//                   newest and goes back from there, and down past the newest picks nothing again
//   ctrl+l          in: the channel's messages, then the picked message's thread
//   ctrl+enter      the same, for what is picked: into the channel, the thread, the fold. Unlike
//                   enter, it never sends what is typed
//   ctrl+h          back out: thread, messages, channels
//   enter           say what is typed: in the open channel, or as a reply in the open thread.
//                   With nothing typed: in, like ctrl+l, or approve the task that waits for it
//   1-9             with nothing typed, in the thread of a task that asks for a decision: decide it
//   ctrl+x, ctrl+r  in a task's thread: cancel it, reopen it
//   escape          back out like ctrl+h, and from the channels, close
//   shift+enter     a new line in what is being written (alt+enter too)
//   the mouse       a click picks; on a code box it copies the code. Dragging marks text in the one
//                   column it started in, the messages or the thread, and letting go copies it
//   ctrl+u, ctrl+d  half a page up and down, with nothing picked: for reading a long message
//   n, m            among the channels: a new channel, a new direct message. The box asks for the
//                   channel's name (and, after it, who is in it: release @parser), or for who the
//                   message is to. A click on the + of a heading does the same
//
// The mouse works everywhere: a click picks a channel, a message or a reply, a click on the picked
// message opens its thread, and the wheel moves through whatever it is over. The key that
// opened the screen (alt+c) closes it.
//
// The arrows and tab move as well. Tags in what I write decide who is told, as for the
// agents: @parser, @everyone. While the word I am typing starts with @, the names it can
// become are listed above the box: ctrl+j and ctrl+k pick one, enter or tab takes it.

import { type Component, CURSOR_MARKER, type Focusable, getPngDimensions, Image, Input, type KeyId, Markdown, type MarkdownTheme, matchesKey, renderFakeCursor, sliceByColumn, stripTerminalSequences, type TuiMouseEvent, type TuiMouseEventResult, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { unseen } from "./chat-act.ts";
import { type Chat, EVERYONE, isOpen, MAIN, membersOf, nameOf, type State, type Thread } from "./chat.ts";
import { colorOf, NOTE_BOX, type NoteBox, Notes, parseSent, type ReadTarget, type SentNote } from "./notes.ts";
import { Reader } from "./reader.ts";

export interface Paint {
	fg(color: any, text: string): string;
	bg(color: any, text: string): string;
	bold(text: string): string;
	inverse(text: string): string;
	italic?(text: string): string;
}
export interface TypingBox {
	focused: boolean;
	getValue(): string;
	setValue(value: string): void;
	handleInput(data: string): void;
	insert(text: string): void;
	cursor(): number;
	busy?(): boolean;
	label?(): string;
	selection?(): [number, number] | undefined;
	shape?(): void;
	write?(): void;
	release?(): void;
	readWith?(target: ReadTarget): void;
}

function plainBox(input: Input): TypingBox {
	return {
		get focused() {
			return input.focused;
		},
		set focused(value: boolean) {
			input.focused = value;
		},
		getValue: () => input.getValue(),
		setValue: (value) => input.setValue(value),
		handleInput: (data) => input.handleInput(data),
		insert: (text) => {
			for (const letter of text) input.handleInput(letter);
		},
		cursor: () => Math.min(input.getValue().length, (input as unknown as { cursor?: number }).cursor ?? input.getValue().length),
	};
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
	/** The name of the pi the screen was opened in. */
	here?(): string;
	/** Say `text`: as a reply on thread `id`, or as a new message in `channel`. */
	say(text: string, id?: number, channel?: string): string;
	/** Make a channel with these members beside me. */
	channel(name: string, members: string[]): string;
	/** Say `text` to one agent directly. */
	dm(name: string, text: string): string;
	/** How far I have read in each channel and direct message, as kept from the last time; undefined when nothing was kept. */
	marks(): Record<string, number> | undefined;
	/** Keep how far I have read. */
	mark(marks: Record<string, number>): void;
	/** Put text on the clipboard. */
	copy(text: string): void;
	/** I have read the messages at these places in the chat. */
	seen(seqs: number[]): void;
	/** The picture kept under this file name, as base64 PNG; undefined when the file is gone. */
	figure(name: string): string | undefined;
	unblock(id: number, choice?: string): string;
	reopen(id: number): string;
	cancel(id: number): string;
}

const MARK: Record<State, [mark: string, color: string]> = {
	blocked: ["⚑", "warning"],
	claimed: ["◐", "accent"],
	paused: ["‖", "muted"],
	ready: ["○", "muted"],
	waiting: ["○", "muted"],
	completed: ["✓", "success"],
	failed: ["✗", "error"],
	canceled: ["–", "muted"],
};
/**
 * The colours agents' names take: twelve that are far apart, in an order that keeps neighbours apart
 * too. They are the terminal's own numbered colours, not the theme's, which has too few that differ.
 */
const NAME_COLORS = [39, 208, 41, 170, 220, 203, 44, 141, 149, 175, 67, 180].map((color) => `\x1b[38;5;${color}m`);
/** From this width on, a thread opens beside its channel and not in its place. */
const THREE_COLUMNS = 110;

/**
 * A name's colour: mine and that of a pi I started are the theme's; a subagent has the one it was given
 * when it started. It is a colour of the theme by name, or the code that turns one of the agents' colours on.
 */
export function nameColor(chat: Chat, name: string): string {
	if (name === "you") return "syntaxKeyword";
	if (chat.isLead(name)) return "accent";
	return NAME_COLORS[(chat.agents.get(name)?.color ?? name.length) % NAME_COLORS.length]!;
}

/** Text in a name's colour. */
export const inked = (theme: Paint, color: string, text: string) => (color.startsWith("\x1b") ? `${color}${text}\x1b[39m` : theme.fg(color, text));

/** The mark of the program an agent runs in: pi, Claude Code, Codex, Antigravity. It stands before the agent's name among the direct messages. */
const HARNESS: Record<string, string> = { pi: "π", claude: "✻", codex: "⬡", agy: "Λ" };

const clock = (at: number) => (at ? new Date(at).toTimeString().slice(0, 5) : "");
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** The day something was said, as it is called today: Today, Yesterday, or its date. */
function day(at: number, now: number): string {
	const ago = Math.round((midnight(now) - midnight(at)) / 86_400_000);
	return ago === 0 ? "Today" : ago === 1 ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

/**
 * A line break in what is being typed. The box I type in holds one line and takes no real break, so
 * this stands in for one until the message is sent.
 */
const BREAK = "\u2028";
/** Marks the lines Markdown draws around a code block (```python and ```), so that a box can be drawn in their place. */
const FENCE = "\uE000";
/**
 * Stands, unseen, at the start of every line of a code box, with the place of the box's code among the
 * codes drawn: a click on such a line copies that code. A terminal passes over it.
 */
const CODE = "\x1b_chat:code:";
/** A line without what colours it and without what stands in it unseen. */
const plain = (line: string) => line.replace(/\x1b_[^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;]*m/g, "");
/** How many rows the box I write in may grow to. */
const BOX_ROWS = 5;

/** Cut text into rows of at most `width` columns, at its line breaks and at spaces where there are any. Each row is where it starts and ends. */
function wrap(text: string, width: number): [from: number, to: number][] {
	const rows: [number, number][] = [];
	let from = 0;
	while (text.length - from > 0) {
		let to = from;
		let space = -1;
		while (to < text.length && text[to] !== BREAK && visibleWidth(text.slice(from, to + 1)) <= width) {
			if (text[to] === " ") space = to;
			to++;
		}
		// A line break ends its row and stays on it. Any other row that is not the last ends after its last space, so no word is cut that fits on a row.
		if (text[to] === BREAK) to++;
		else if (to < text.length && space >= from) to = space + 1;
		if (to === from) to++;
		rows.push([from, to]);
		from = to;
	}
	// After a line break at the very end there is an empty row, for the cursor.
	if (!rows.length || text.endsWith(BREAK)) rows.push([text.length, text.length]);
	return rows;
}

/**
 * A row of the left column: a heading, a channel, a direct message, or the fold that holds the direct
 * messages between agents, with how many there are. Headings are passed over.
 */
type Place = { head: string; makes?: "channel" | "dm" } | { channel: string } | { dm: Thread } | { fold: number } | { draft: string };
/** One thing said: a message, or a reply in its thread. */
interface Said {
	by: string;
	at: number;
	seq: number;
	text: string;
	figure?: string;
}

/** How a picture's first line starts: the terminal draws it from that cell down over the rows that follow. */
const PICTURE = "\x1b_G";
const reader = new Reader();
const notes = new Notes(reader);
const READ_MARGIN = 2;
const MESSAGE_START = "\x1b]133;A\x07";
const noteBox = () => (globalThis as any)[NOTE_BOX] as NoteBox | undefined;
type Column = "messages" | "thread";
/** How many rows a picture may take: enough to read, and a message with one still fits on a screen. */
const PICTURE_ROWS = 14;

export class ChatScreen implements Component, Focusable {
	private readonly tui: Screen;
	private readonly theme: Paint;
	private readonly keys: Keys;
	private readonly actions: ChatActions;
	private readonly title: string;
	private readonly drafts: Map<string, string>;
	private readonly close: () => void;
	/** The key that opened the screen, which also closes it. */
	private readonly toggle: KeyId | undefined;
	/** How Markdown is drawn, and what was drawn already: a message is laid out once per width, not on every key. */
	private readonly markdown: MarkdownTheme;
	/** The same, for a message with code in it: the lines around a code block are marked, and the code is not moved in. */
	private readonly fenced: MarkdownTheme;
	private readonly laid = new Map<string, string[]>();
	/** The pictures drawn so far, by file and width, and how many rows each line that starts one covers. */
	private readonly pictures = new Map<string, Image>();
	private readonly pictureRows = new Map<string, { rows: number; height: number }>();
	/** How high each picture is, in its own pixels. */
	private readonly heights = new Map<string, number>();
	/** The code of every box drawn, as it was written; and, while one message is laid out, the code of its blocks in order. */
	private codes: string[] = [];
	private raw: string[] = [];
	private readonly input: TypingBox;
	/** Where the columns were drawn last, for the mouse: what a click on a row of each picks, and what the wheel moves. */
	private regions: { from: number; to: number; lines?: string[]; pick(row: number, twice: boolean): void; move(by: number): void }[] = [];
	/** For the blocks drawn last: which block each line belongs to, -1 for the gaps between them. */
	private owners: number[] = [];
	private chat: Chat;
	private places: Place[] = [];
	private at = 1;
	/** Where the keys go: the channels, the open channel's messages, or one message's thread. */
	private side: "channels" | "messages" | "thread" = "channels";
	/** The message picked in the open channel; -1 for none, which shows the newest. */
	private message = -1;
	/** What is picked in the open thread: 0 is the message it hangs under, then its replies; -1 for none. */
	private reply = -1;
	/**
	 * The text marked with the mouse: the column it is in (by where that starts), and the two ends, each
	 * a row of the column's lines and a cell in it. It never leaves its column.
	 */
	private marked: { from: number; anchor: [row: number, cell: number]; focus: [row: number, cell: number] } | undefined;
	/** Each column's lines as drawn last, by where the column starts: what marked text is read from. */
	private readonly drawn = new Map<number, string[]>();
	/** Errors sit above the box; copy feedback uses its border. Both clear on the next key. */
	private note = "";
	private copied = false;
	/** Which of the names offered for the tag being typed is picked. */
	private offer = 0;
	/** Whether the direct messages between agents are listed, or folded into one row. */
	private others = false;
	/** What the box is asking for, when I am making something: a new channel's name, or who a new direct message is to. */
	private asking: "channel" | "dm" | undefined;
	/** The agent a direct message is being written to, before its first message makes the conversation. */
	private draft: string | undefined;
	/** How far I have read, by channel (#name) and direct message (@id); under "", how far the chat was when I first looked. */
	private marks: Record<string, number>;
	/**
	 * The place I am at, and how far I had read there when I came. What was said after that is new on this
	 * visit: `since` is where "new" is drawn, and is nowhere when I came to nothing new.
	 */
	private visiting = "";
	private came = Number.POSITIVE_INFINITY;
	private since = Number.POSITIVE_INFINITY;
	/** How far I have read in each thread of that place on this visit: opening a thread reads it. */
	private readonly seenIn = new Map<number, number>();
	/** The thread that is open, and where its "new" is drawn for as long as it stays open. */
	private reading: number | undefined;
	private threadSince = Number.POSITIVE_INFINITY;
	/** Where what is in the box was typed. */
	private writing: string | undefined;
	private closed = false;
	/** How many lines each column is moved from where it would stand, by ctrl+u and ctrl+d. Picking something puts it back. */
	private shift = { messages: 0, thread: 0 };
	private layout: Partial<Record<Column, { plain: string[]; first: number; room: number }>> = {};
	private columns = new Map<Column, { x: number; width: number }>();
	private readingIn: Column | undefined;
	private readonly chrome = new Set<string>();

	constructor(tui: Screen, theme: Paint, keys: Keys, actions: ChatActions, title: string, close: () => void, markdown: MarkdownTheme, toggle?: KeyId, drafts = new Map<string, string>(), box?: TypingBox) {
		this.drafts = drafts;
		this.input = box ?? plainBox(new Input({ prompt: "" }));
		reader.stop();
		const target: ReadTarget = {
			get active() {
				return reader.active;
			},
			read: (command, count) => this.readKey(command, count),
			comment: () => this.commentHere(),
			stop: () => reader.stop(),
		};
		this.input.readWith?.(target);
		this.markdown = markdown;
		this.fenced = {
			...markdown,
			codeBlockIndent: "",
			codeBlockBorder: (text) => `${FENCE}${text}`,
			// The code as it was written is kept as it is drawn, for copying.
			highlightCode: (code, lang) => {
				this.raw.push(code);
				return markdown.highlightCode ? markdown.highlightCode(code, lang) : code.split("\n").map((line) => markdown.codeBlock(line));
			},
		};
		this.toggle = toggle;
		this.tui = tui;
		this.theme = theme;
		this.keys = keys;
		this.actions = actions;
		this.title = title;
		this.close = close;
		this.chat = actions.read();
		// Channel history starts as read. Personal DMs use explicit receipts, including before the first visit.
		const kept = actions.marks();
		this.marks = kept ?? { "": this.chat.seq };
		if (!kept) actions.mark(this.marks);
		this.refresh(false);
		// Open among the channels, on the one where something waits for me if there is one. Nothing is gone into for me.
		const now = Date.now();
		const waiting = this.chat.threads.find((thread) => thread.task && this.chat.state(thread, now) === "blocked");
		const place = waiting ? this.places.findIndex((row) => "channel" in row && row.channel === waiting.channel) : -1;
		if (place !== -1) this.at = place;
		this.read();
		this.readThread();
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
	refresh(read = true): void {
		const was = this.place;
		const picked = this.stream()[this.message]?.id;
		this.chat = this.actions.read();
		// Direct messages with me come first; what agents say to each other directly is theirs, and stays folded.
		const dms = this.chat.threads.filter((thread) => thread.dm);
		const mine = dms.filter((thread) => membersOf(thread).includes("you"));
		const theirs = dms.filter((thread) => !membersOf(thread).includes("you"));
		// A conversation that exists now is no draft any more.
		if (this.draft && mine.some((thread) => membersOf(thread).includes(this.draft!))) this.draft = undefined;
		this.places = [
			{ head: "Channels", makes: "channel" },
			...[MAIN, ...this.chat.channels.keys()].map((channel) => ({ channel })),
			{ head: "" },
			{ head: "Direct messages", makes: "dm" },
			...mine.map((dm) => ({ dm })),
			...(this.draft ? [{ draft: this.draft }] : []),
			...(theirs.length ? [{ head: "" }, { fold: theirs.length }, ...(this.others ? theirs.map((dm) => ({ dm })) : [])] : []),
		];
		const found = this.places.findIndex((row) => ("channel" in row && "channel" in was && row.channel === was.channel) || ("dm" in row && "dm" in was && row.dm.id === was.dm.id) || ("fold" in row && "fold" in was) || ("draft" in row && "draft" in was));
		this.at = found === -1 ? 1 : found;
		// The picked message stays picked while others arrive; with none picked, none is, and the newest shows.
		this.message = picked === undefined ? -1 : this.stream().findIndex((thread) => thread.id === picked);
		this.reply = Math.min(this.reply, this.open()?.replies.length ?? -1);
		if (read) this.read();
		this.sync();
		this.tui.requestRender();
	}

	invalidate(): void {
	}

	/** Everything said in a channel or a direct message, replies too. */
	private saidIn(place: Place): Said[] {
		const threads = "dm" in place ? [place.dm] : "channel" in place ? this.chat.threads.filter((thread) => !thread.dm && thread.channel === place.channel) : [];
		return threads.flatMap((thread) => [thread, ...thread.replies]);
	}

	/** What a place's reading and its unsent message are kept under. */
	private keyOf(place: Place): string | undefined {
		return "channel" in place ? `#${place.channel}` : "dm" in place ? `@${place.dm.id}` : undefined;
	}

	/** Whether something was said by someone else after `mark`. */
	private isNew(said: Said, mark: number): boolean {
		return said.seq > mark && nameOf(said.by) !== "you";
	}

	/** How many things others said in a place that I have not read. */
	private unread(place: Place): number {
		const key = this.keyOf(place);
		const mark = key ? (this.marks[key] ?? this.marks[""] ?? 0) : Number.POSITIVE_INFINITY;
		return this.saidIn(place).filter((said) => this.isNew(said, mark)).length;
	}

	/**
	 * The place that is open is read by me, as far as it goes. Coming to it, where I had read to is kept
	 * for the visit: that is where "new" is drawn. Personal DMs use readThread instead of channel marks.
	 */
	private read(): void {
		const place = this.place;
		const key = "dm" in place && membersOf(place.dm).includes("you") ? undefined : this.keyOf(place);
		if ((key ?? "") !== this.visiting) {
			this.visiting = key ?? "";
			this.came = key ? (this.marks[key] ?? this.marks[""] ?? 0) : Number.POSITIVE_INFINITY;
			this.since = key && this.unread(place) ? this.came : Number.POSITIVE_INFINITY;
			this.seenIn.clear();
			this.reading = undefined;
		}
		if (!key) return;
		const newest = Math.max(0, ...this.saidIn(place).map((said) => said.seq));
		if (newest > (this.marks[key] ?? this.marks[""] ?? 0)) {
			this.marks[key] = newest;
			this.actions.mark(this.marks);
		}
	}

	/**
	 * The thread that is open is read by me as well: its count of new replies goes at once, and its "new"
	 * line stays where it is until I leave the thread. Opened again, it has none.
	 */
	private readThread(): void {
		// Highlighting a DM in the sidebar previews it; only going into the conversation reads it.
		const thread = this.side === "channels" ? undefined : this.open();
		if (thread?.dm && membersOf(thread).includes("you")) {
			const seqs = unseen(this.chat, "you", thread);
			if (thread.id !== this.reading) this.threadSince = (seqs[0] ?? Infinity) - 1;
			this.reading = thread.id;
			if (seqs.length) this.actions.seen(seqs);
			return;
		}
		if (thread?.id !== this.reading) {
			this.reading = thread?.id;
			const mark = Math.max(this.came, thread ? (this.seenIn.get(thread.id) ?? 0) : 0);
			this.threadSince = thread && [thread, ...thread.replies].some((said) => this.isNew(said, mark)) ? mark : Number.POSITIVE_INFINITY;
		}
		if (thread) this.seenIn.set(thread.id, Math.max(thread.seq, ...thread.replies.map((reply) => reply.seq)));
	}

	/** Where what I type goes: a channel, a direct message, a thread; nowhere among the channels. */
	private target(): string | undefined {
		if (this.asking || this.side === "channels") return undefined;
		const place = this.place;
		if ("draft" in place) return `to ${place.draft}`;
		if (this.side === "thread" && "channel" in place) return this.open() ? `thread ${this.open()!.id}` : undefined;
		return this.keyOf(place);
	}

	/** What is typed belongs to where it was typed: leaving, it is put away; coming back, it is in the box again. */
	private sync(closing = false): void {
		if (this.closed) return;
		// Whatever changed may have opened or closed a thread.
		this.readThread();
		const now = closing ? undefined : this.target();
		if (now === this.writing) return;
		if (this.writing) {
			const left = this.input.getValue();
			if (left.trim()) this.drafts.set(this.writing, left);
			else this.drafts.delete(this.writing);
		}
		this.writing = now;
		this.input.setValue("");
		const kept = now ? this.drafts.get(now) : undefined;
		if (!now || !kept) return;
		this.drafts.delete(now);
		// Put in as a paste, which leaves the cursor at its end.
		this.input.handleInput(`\x1b[200~${kept}\x1b[201~`);
	}

	/** A line across a column with a word in it: in the middle for a day, at the end for "new". */
	private rule(label: string, width: number, fresh: boolean): string {
		const { theme } = this;
		const line = Math.max(0, width - label.length - 3);
		if (fresh) return theme.fg("accent", `${"─".repeat(line)} ${label}`);
		const before = Math.floor(line / 2);
		return `${theme.fg("borderMuted", "─".repeat(before))} ${theme.fg("dim", label)} ${theme.fg("borderMuted", "─".repeat(line - before))}`;
	}

	/** What stands before each thing said in a list: the day where a new one starts, and "new" before the first I had not read. */
	private before(said: Said[], width: number, now: number, since = this.since): string[][] {
		const fresh = said.findIndex((one) => this.isNew(one, since));
		return said.map((one, i) => {
			const lines: string[] = [];
			if (one.at && (i === 0 || midnight(one.at) !== midnight(said[i - 1]!.at))) lines.push(this.rule(day(one.at, now), width, false));
			if (i === fresh) lines.push(this.rule("new", width, true));
			return lines;
		});
	}

	// ── drawing ─────────────────────────────────────────────────────────────

	/** A name's colour: mine, main's, and one per agent in the order they were started. */
	private colorOf(name: string): string {
		return nameColor(this.chat, name);
	}

	/** An agent's name with the mark of the program it runs in before it, in the agent's colour. A pi I started myself is a pi. */
	private named(name: string): string {
		const mark = HARNESS[this.chat.agents.get(name)?.harness ?? (this.chat.isLead(name) ? "pi" : "")];
		return mark ? `${inked(this.theme, this.colorOf(name), mark)} ${name}` : name;
	}

	/** A square in a colour with a letter or a mark in it, in front of who said something. */
	private badge(color: string, letter: string): string {
		return this.theme.inverse(inked(this.theme, color, this.theme.bold(` ${letter} `)));
	}

	/** What was said, as Markdown, under a name: four columns in, tags in the colour of links. */
	private body(text: string, width: number): string[] {
		const key = `${width}\n${text}`;
		const known = this.laid.get(key);
		if (known) return known;
		if (this.laid.size > 400) {
			this.laid.clear();
			this.codes = [];
		}
		const tag = (line: string) => line.replace(/(^|[\s(])@([a-z0-9_-]+)/gi, (_match, before: string, name: string) => `${before}${this.theme.fg("mdLink", `@${name}`)}`);
		// Code stands in a box of its own, which takes four columns: a message with code is laid out that much narrower.
		const code = text.includes("```");
		this.raw = [];
		const drawn = text.trim() ? new Markdown(text.trim(), 0, 0, code ? this.fenced : this.markdown).render(Math.max(1, width - (code ? 8 : 4))) : [];
		const lines = (code ? this.boxed(drawn) : drawn).map((line) => `    ${tag(line)}`);
		this.laid.set(key, lines);
		return lines;
	}

	/** Each code block in a dashed box as wide as its longest line, in place of the lines Markdown draws around it. */
	private boxed(lines: readonly string[]): string[] {
		const edge = (text: string) => this.theme.fg("borderMuted", text);
		const out: string[] = [];
		let code: string[] | undefined;
		let block = 0;
		// What stands before the block on its lines: the indent of a list it is in.
		let lead = "";
		for (const line of lines) {
			const at = line.indexOf(FENCE);
			if (at === -1) (code ?? out).push(line);
			else if (!code) {
				code = [];
				lead = line.slice(0, at);
			} else {
				// Markdown fills each line out to the column: without that, the box is as wide as the code.
				const rows = code.map((row) => (row.startsWith(lead) ? row.slice(lead.length) : row).replace(/ +$/, ""));
				const wide = Math.max(8, ...rows.map((row) => visibleWidth(row)));
				// Each line of the box says, unseen, which code it is: a click on it copies that.
				const mark = `${CODE}${this.codes.push(this.raw[block++] ?? "") - 1}\x07`;
				out.push(`${mark}${lead}${edge(`╭${"┄".repeat(wide + 2)}╮`)}`, ...rows.map((row) => `${mark}${lead}${edge("┆")} ${row}${" ".repeat(wide - visibleWidth(row))} ${edge("┆")}`), `${mark}${lead}${edge(`╰${"┄".repeat(wide + 2)}╯`)}`);
				code = undefined;
			}
		}
		// A block that was never closed stays as it was written.
		return code ? [...out, ...code] : out;
	}

	/**
	 * The line that draws a picture, made to draw only some of its rows: `shown` of them, after `hidden`
	 * at its top. The terminal is told which strip of the picture that is, and how many rows it takes.
	 */
	private cut(line: string, picture: { rows: number; height: number }, hidden: number, shown: number): string {
		const controls = /\x1b_G([^;]*);/.exec(line);
		if (!controls || !picture.height) return `    ${this.theme.fg("dim", "▣ a figure: move to it to see it")}`;
		const from = Math.floor((picture.height * hidden) / picture.rows);
		const to = Math.min(picture.height, Math.ceil((picture.height * (hidden + shown)) / picture.rows));
		const kept = controls[1]!.split(",").filter((control) => !/^[yhr]=/.test(control));
		return `${line.slice(0, controls.index)}\x1b_G${[...kept, `y=${from}`, `h=${Math.max(1, to - from)}`, `r=${shown}`].join(",")};${line.slice(controls.index + controls[0].length)}`;
	}

	/** The picture that goes with something said, in the middle of the column: the line that draws it, then the rows it covers. */
	private picture(name: string | undefined, width: number): string[] {
		if (!name) return [];
		const cells = Math.max(8, Math.min(width - 4, 96));
		const key = `${name}:${cells}`;
		let image = this.pictures.get(key);
		if (!image) {
			const data = this.actions.figure(name);
			if (!data) return [`    ${this.theme.fg("dim", "▣ a figure, whose file is gone")}`];
			this.heights.set(key, getPngDimensions(data)?.heightPx ?? 0);
			image = new Image(data, "image/png", { fallbackColor: (text) => this.theme.fg("dim", text) }, { maxWidthCells: cells, maxHeightCells: PICTURE_ROWS });
			this.pictures.set(key, image);
		}
		const drawn = image.render(cells);
		// The line that draws a picture says how many columns it takes: with that, it stands in the middle. What stands in for one that cannot be drawn is text, four columns in like the rest.
		const columns = Number(/\x1b_G[^;\x1b]*\bc=(\d+)/.exec(drawn[0] ?? "")?.[1]);
		const lines = drawn.map((line) => `${" ".repeat(columns ? Math.max(0, Math.floor((width - columns) / 2)) : 4)}${line}`);
		if (lines[0]?.includes(PICTURE)) this.pictureRows.set(lines[0], { rows: lines.length, height: this.heights.get(key) ?? 0 });
		return lines;
	}

	/** One thing said, as a block: who and when, then all of it. A report opens with its outcome, set apart. */
	private said(one: Said, width: number, report = false): string[] {
		const { theme } = this;
		const head = this.who(one.by, one.at);
		const sent = parseSent(one.text);
		if (sent) return [head, ...this.quoted(sent.notes, width), ...(sent.rest.trim() ? ["", ...this.body(sent.rest, width)] : [])];
		const outcome = report ? /^Outcome:\s*(\w+)[.:;,]?\s*/i.exec(one.text.trimStart()) : null;
		if (!outcome) return [head, ...this.body(one.text, width), ...this.picture(one.figure, width).map((line) => this.frame(line))];
		const failed = outcome[1]!.toLowerCase() === "failed";
		return [head, this.frame(`    ${theme.fg(failed ? "error" : "success", `${failed ? "✗" : "✓"} ${outcome[1]!.toLowerCase()}`)}`), ...this.body(one.text.trimStart().slice(outcome[0].length), width)];
	}

	private italic(text: string): string {
		return this.theme.italic?.(text) ?? text;
	}

	private quoted(list: SentNote[], width: number): string[] {
		return list.flatMap((note, i) => [
			...(i ? [""] : []),
			this.frame(`    ${this.theme.fg(colorOf({ n: note.n, sent: false }), "▎")} ${this.theme.fg("dim", this.italic(truncateToWidth(note.quote, Math.max(8, width - 8), "…")))}`),
			...this.body(note.text, width),
		]);
	}

	/** The line that says who said something, and when. */
	private who(by: string, at: number): string {
		const name = nameOf(by);
		const color = this.colorOf(name);
		return this.frame(`${this.badge(color, name.charAt(0).toUpperCase())} ${this.theme.bold(inked(this.theme, color, name))}  ${this.theme.fg("dim", clock(at))}`);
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
				: state === "claimed" || state === "paused"
					? theme.fg("dim", `${nameOf(thread.holder ?? "someone")} ${state === "paused" ? "is paused" : "is on it"}`)
					: theme.fg(state === "failed" ? "error" : "dim", state === "completed" || state === "failed" ? `${state}${through}` : thread.to.length ? `for ${thread.to.join(", ")}` : "open");
		const lines = [this.who(thread.by, thread.at), `    ${this.badge(color, mark)} ${theme.bold(thread.title)}  ${theme.fg("dim", `#${thread.id}`)}`, this.frame(`        ${stands}`)];
		if (thread.outcome && (state === "blocked" || state === "completed" || state === "failed")) lines.push(...this.body(thread.outcome, width - 4).map((line) => `    ${line}`));
		if (thread.choice) lines.push(this.frame(`        ${theme.fg("dim", `decided: ${thread.choice}`)}`));
		return lines;
	}

	/** A message or task of the channel, as a block with what hangs under it: how many replies. */
	private block(thread: Thread, width: number, now: number): string[] {
		const lines = thread.task ? this.card(thread, width, now) : this.said(thread, width, thread.report);
		const replies = thread.replies.length;
		// New are the replies since I came to the channel, or since I last had the thread open.
		const mark = Math.max(this.came, this.seenIn.get(thread.id) ?? 0);
		const fresh = thread.replies.filter((reply) => this.isNew(reply, mark)).length;
		return replies ? [...lines, this.frame(`    ${this.theme.fg("mdLink", `↳ ${replies} ${replies === 1 ? "reply" : "replies"}`)}${fresh ? `  ${this.theme.fg("accent", `● ${fresh} new`)}` : ""}`)] : lines;
	}

	/** Blocks one under the other, as many lines as there is room for: their end, or with one picked, that one lit and in view. */
	private blocks(blocks: string[][], before: string[][], picked: number | undefined, width: number, room: number, column: "messages" | "thread"): string[] {
		const lines: string[] = [];
		const plain: string[] = [];
		const owners: number[] = [];
		let from = 0;
		let to = 0;
		blocks.forEach((block, i) => {
			for (const line of before[i] ?? []) {
				lines.push(line, "");
				plain.push("", "");
				owners.push(-1, -1);
			}
			const on = i === picked;
			if (on) from = lines.length;
			// The picked block is lit, but not the rows its picture covers: a picture stands on the plain ground.
			let pictured = 0;
			const lit = block.map((line) => {
				pictured = this.pictureRows.get(line)?.rows ?? pictured;
				return pictured-- > 0 ? line : this.theme.bg("selectedBg", truncateToWidth(line, width, "…", true));
			});
			lines.push(...(on ? lit : block), "");
			const readable = block.map((line) => (this.chrome.has(line) ? "" : line));
			const opens = readable.findIndex((line) => stripTerminalSequences(line).trim());
			if (opens !== -1) readable[opens] = `${MESSAGE_START}${readable[opens]}`;
			plain.push(...readable, "");
			owners.push(...block.map(() => i), -1);
			if (on) to = lines.length - 1;
		});
		// The end, or as much further back as the picked block needs.
		const stands = picked === undefined ? Math.max(0, lines.length - room) : Math.max(0, Math.min(from, Math.max(to - room, lines.length - room)));
		// From there, as far as the page was moved, and never past either end.
		const first = Math.max(0, Math.min(stands + this.shift[column], Math.max(0, lines.length - room)));
		this.shift[column] = first - stands;
		// A picture that an edge of the column cuts is drawn in part: the rows of it that are in view, from the first of them.
		lines.forEach((line, i) => {
			const picture = this.pictureRows.get(line);
			if (!picture || i + picture.rows <= first || i >= first + room) return;
			const hidden = Math.max(0, first - i);
			const shown = Math.min(i + picture.rows, first + room) - (i + hidden);
			if (shown === picture.rows) return;
			lines[i] = "";
			lines[i + hidden] = this.cut(line, picture, hidden, shown);
		});
		this.layout[column] = { plain, first, room };
		this.owners = owners.slice(first, first + room);
		return lines.slice(first, first + room);
	}

	/**
	 * "parser is typing…", for who is writing a message right now; nothing when nobody is. It stands above the
	 * box of the channel or thread they write in, and under a message of the channel that is being replied to.
	 */
	private typing(names: string[]): string[] {
		if (!names.length) return [];
		const who = names.map((name) => inked(this.theme, this.colorOf(name), name)).join(this.theme.fg("dim", ", "));
		// Three dots that fill up and start over, a step each time the screen is drawn again while someone types.
		const dots = "•".repeat(1 + (Math.floor(Date.now() / 400) % 3)).padEnd(3);
		return [this.frame(`    ${who} ${this.theme.fg("dim", `${names.length > 1 ? "are" : "is"} typing`)} ${this.theme.fg("accent", dots)}`)];
	}

	/** The open channel's messages and tasks, the newest at the bottom, each with who is replying to it right now. */
	private streamLines(width: number, room: number, now: number): string[] {
		const stream = this.stream();
		this.owners = [];
		if (!stream.length) return [this.theme.fg("dim", "    Nothing here yet.")];
		return this.blocks(stream.map((thread) => [...this.block(thread, width, now), ...this.typing(this.chat.typingAt({ on: thread.id }, now))]), this.before(stream, width, now), this.side === "channels" || this.message < 0 ? undefined : this.message, width, room, "messages");
	}

	/** A thread in full: the message or the task, then every reply, each one to be picked like a message of a channel. */
	private threadLines(thread: Thread, width: number, room: number, now: number): string[] {
		const root = thread.task ? [...this.card(thread, width, now), ...this.body(thread.text, width)] : this.said(thread, width, thread.report);
		return this.blocks([root, ...thread.replies.map((reply) => this.said(reply, width))], this.before([thread, ...thread.replies], width, now, this.threadSince), this.side === "thread" && this.reply >= 0 ? this.reply : undefined, width, room, "thread");
	}

	/** What stands over a thread, as over a channel: who is in it, which is who a message there reaches without a tag. */
	private threadHead(thread: Thread): string {
		const inIt = this.chat.partOf(thread).map((name) => inked(this.theme, this.colorOf(name), name)).join("  ");
		return `${this.theme.bold("Thread")}${inIt ? `   ${inIt}` : ""}`;
	}

	/** The cells of each row that are marked: from the earlier end to the later, whole rows between them. */
	private spans(width: number): Map<number, [from: number, to: number]> {
		const spans = new Map<number, [number, number]>();
		if (!this.marked) return spans;
		const [start, end] = [this.marked.anchor, this.marked.focus].sort((a, b) => a[0] - b[0] || a[1] - b[1]) as [[number, number], [number, number]];
		for (let row = start[0]; row <= end[0]; row++) spans.set(row, [row === start[0] ? start[1] : 0, row === end[0] ? end[1] + 1 : width]);
		return spans;
	}

	/**
	 * While I am choosing among the channels, what is in them stands back: its lines lose their colours
	 * and are dim. A picture stays as it is.
	 */
	private faded(lines: string[]): string[] {
		if (this.side !== "channels" || this.asking) return lines;
		return lines.map((line) => (line.includes(PICTURE) ? line : this.theme.fg("dim", line.replace(/\x1b\[[0-9;]*m/g, ""))));
	}

	/** A column as it is shown: dim while I am choosing a place, and with the text marked in it lit. Its lines are kept, to read the marked text from. */
	private lit(lines: string[], from: number, width: number): string[] {
		this.drawn.set(from, lines);
		const shown = this.faded(lines);
		if (this.marked?.from !== from) return shown;
		const spans = this.spans(width);
		return shown.map((line, i) => {
			const span = spans.get(i - 2);
			if (!span || line.includes(PICTURE)) return line;
			const [a, b] = span;
			return `${sliceByColumn(line, 0, a, true)}\x1b[0m\x1b[7m${plain(sliceByColumn(line, a, b - a, true))}\x1b[27m${sliceByColumn(line, b, Math.max(0, width - b), true)}`;
		});
	}

	/** The marked text as it is copied: each row without what fills it out, a code box without its sides, and without the indent they share. */
	private markedText(width: number): string {
		const lines = this.drawn.get(this.marked?.from ?? -1) ?? [];
		const rows = [...this.spans(width)]
			.map(([row, [a, b]]) => {
			const line = lines[row + 2] ?? "";
			const text = line.includes(PICTURE) ? "" : plain(sliceByColumn(line, a, b - a, true)).trimEnd();
			return { whole: a === 0, edge: /^\s*[╭╰]┄+[╮╯]$/.test(text), text: text.replace(/^(\s*)┆ (.*?)\s*┆$/, "$1$2") };
		}).filter((row) => !row.edge);
		const indent = Math.min(...rows.filter((row) => row.whole && row.text.trim()).map((row) => row.text.length - row.text.trimStart().length), Number.POSITIVE_INFINITY);
		return rows.map((row) => (row.whole && Number.isFinite(indent) ? row.text.slice(indent) : row.text)).join("\n").trim();
	}

	/** The box I write in: its label on the top edge, lit while it is where my typing goes. */
	private box(label: string, width: number, active: boolean, showCopy = true): string[] {
		const { theme } = this;
		const edge = (text: string) => theme.fg(active ? "accent" : "borderMuted", text);
		const top = truncateToWidth(`─ ${label} `, Math.max(0, width - 2), "");
		const inner = Math.max(1, width - 4);
		const rows = active ? this.typed(inner) : [""];
		const mode = active ? (this.input.label?.() ?? "") : "";
		const room = Math.max(0, width - 2 - visibleWidth(mode));
		const copied = showCopy && this.copied && room >= 9 ? edge("─") + theme.fg("success", " Copied ") : "";
		const bottom = edge("╰") + copied + edge("─".repeat(room - visibleWidth(copied))) + mode + edge("╯");
		return [edge(`╭${top}${"─".repeat(Math.max(0, width - 2 - visibleWidth(top)))}╮`), ...rows.map((row) => `${edge("│")} ${row}${" ".repeat(Math.max(0, inner - visibleWidth(row)))} ${edge("│")}`), bottom];
	}

	/** What is typed, on as many rows as it takes up to a handful, with the cursor in it and its row always among them. */
	private typed(width: number): string[] {
		const value = this.input.getValue();
		const cursor = Math.min(value.length, this.input.cursor());
		const selected = this.input.selection?.();
		const show = (from: number, to: number) => {
			const text = value.slice(from, to);
			if (!selected || selected[1] <= from || selected[0] >= to) return text.replace(BREAK, "");
			const [a, b] = [Math.max(selected[0], from) - from, Math.min(selected[1], to) - from];
			return `${text.slice(0, a)}\x1b[7m${text.slice(a, b)}\x1b[27m${text.slice(b)}`.replace(BREAK, "");
		};
		// One column is kept free, for the cursor after the last letter of a full row.
		const rows = wrap(value, Math.max(1, width - 1));
		let on = rows.findIndex(([from, to]) => cursor >= from && cursor < to);
		if (on === -1) on = rows.length - 1;
		// The last rows show, or the cursor's row and those after it when it is further up.
		const first = Math.max(0, Math.min(on, rows.length - BOX_ROWS));
		return rows.slice(first, first + BOX_ROWS).map(([from, to], i) => {
			if (first + i !== on) return show(from, to);
			if (selected) return `${show(from, cursor)}${this.input.focused ? CURSOR_MARKER : ""}${show(cursor, to)}`;
			const rest = value.slice(cursor, to).replace(BREAK, "");
			const at = [...rest][0];
			return `${value.slice(from, cursor)}${this.input.focused ? CURSOR_MARKER : ""}${renderFakeCursor(at ?? " ")}${rest.slice(at?.length ?? 0)}`;
		});
	}

	/** A column: its heading, its lines, then what stands at its foot. */
	private column(head: string, lines: string[], foot: string[], width: number, height: number): string[] {
		const room = Math.max(0, height - 2 - foot.length);
		const shown = lines.slice(0, room);
		// A line that draws a picture is left as it is, and only filled out to the column's width.
		return [head, "", ...shown, ...Array.from({ length: room - shown.length }, () => ""), ...foot].map((line) => (line.includes(PICTURE) ? `${line}${" ".repeat(Math.max(0, width - line.indexOf(PICTURE)))}` : truncateToWidth(line, width, "…", true)));
	}

	/**
	 * The names the tag being typed can become: everyone, then the open channel's members, then the other
	 * agents and the channels. None when the last word is not a tag, or is already the only name it can be.
	 */
	private offers(): string[] {
		// For a new direct message, the agents it can be to, by what is typed so far.
		if (this.asking === "dm") {
			const typed = this.input.getValue().trim().replace(/^@/, "").toLowerCase();
			return this.agents().filter((name) => name.startsWith(typed) && name !== typed);
		}
		const tag = this.side === "channels" && !this.asking ? undefined : /(?:^|\s)@([a-z0-9_-]*)$/i.exec(this.input.getValue())?.[1]?.toLowerCase();
		if (tag === undefined) return [];
		const place = this.place;
		const channel = this.open()?.channel || ("channel" in place ? place.channel : MAIN);
		const running = [...this.chat.agents.values()].filter((agent) => !agent.gone).map((agent) => agent.name);
		const names = [...new Set([EVERYONE, ...this.chat.members(channel), ...running, ...this.chat.channels.keys()])].filter((name) => name !== "you" && name.startsWith(tag));
		return names.length === 1 && names[0] === tag ? [] : names;
	}

	/**
	 * The agents that are running, as Slack lists who is online: a heading, then each name after a dot
	 * for what it is doing. Green: at work. Yellow: a task of its waits for my decision. Dim: stopped,
	 * its tasks paused. Hollow: idle, and the pis I started, whose work the chat does not record.
	 * The pi the screen was opened in comes first, in bold, marked "here". At most `most` lines; past
	 * that, how many more there are.
	 */
	private people(now: number, most: number): string[] {
		const { theme } = this;
		const here = this.actions.here?.();
		const names = this.agents().sort((a, b) => Number(b === here) - Number(a === here));
		if (!names.length || most < 3) return [];
		const dot = (name: string) => {
			const agent = this.chat.agents.get(name);
			if (!agent) return theme.fg("dim", "○");
			if (this.chat.threads.some((thread) => thread.task && thread.base === "blocked" && nameOf(thread.blocker ?? "") === name)) return theme.fg("warning", "●");
			if (agent.stopped) return theme.fg("dim", "●");
			return this.chat.busy(agent, now) ? theme.fg("success", "●") : theme.fg("dim", "○");
		};
		const fit = names.length > most - 2 ? most - 3 : names.length;
		const more = names.length - fit;
		return ["", theme.fg("dim", "Agents"), ...names.slice(0, fit).map((name) => (name === here ? `  ${dot(name)} ${theme.bold(this.named(name))}${theme.fg("dim", " here")}` : `  ${dot(name)} ${this.named(name)}`)), ...(more ? [theme.fg("dim", `  + ${more} more`)] : [])];
	}

	/** The agents that are running: the pis I started, and their subagents. */
	private agents(): string[] {
		return [...[...this.chat.leads.values()].filter((lead) => !lead.gone).map((lead) => lead.name), ...[...this.chat.agents.values()].filter((agent) => !agent.gone).map((agent) => agent.name)];
	}

	/** Finish the tag being typed as the picked name, by typing the rest of it: the cursor stays where typing leaves it. */
	private take(name: string): void {
		if (this.asking === "dm") return this.input.setValue(""), void this.writeTo(name);
		const typed = /@([a-z0-9_-]*)$/i.exec(this.input.getValue())?.[1] ?? "";
		this.input.insert(`${name.slice(typed.length)} `);
		this.offer = 0;
	}

	render(width: number): string[] {
		this.columns.clear();
		return this.paintNotes(this.draw(width));
	}

	private readColumn(): Column | undefined {
		if (this.side === "channels" || this.asking) return undefined;
		return this.open() ? "thread" : "messages";
	}

	private paintNotes(screen: string[]): string[] {
		const column = this.readColumn();
		const laid = column && this.layout[column];
		const at = column && this.columns.get(column);
		if (!laid || !at || (!reader.active && !notes.list.length)) return screen;
		const theme = this.theme as any;
		const editing = noteBox()?.editing(notes);
		const frame = { rows: laid.plain, rect: { x: at.x, y: 2, width: at.width, height: laid.room }, top: laid.first, theme };
		let out = notes.highlight(screen, frame);
		if (reader.active && !editing) out = reader.paint(out, laid.plain, { rect: frame.rect }, laid.first, theme, (this.tui as any).getShowHardwareCursor?.() === true);
		const hover = reader.active && reader.cursor && !editing ? notes.at(reader.cursor) : undefined;
		return notes.decorate(out, frame, hover, editing);
	}

	private readKey(command: string, count: number): boolean {
		const column = this.readColumn();
		const laid = column && this.layout[column];
		if (!column || !laid) return false;
		if (command === "y") {
			this.copy(reader.text(laid.plain));
			return true;
		}
		const starting = !reader.active || this.readingIn !== column;
		if (starting) reader.start(laid.plain, laid.first, laid.room);
		if (!reader.active) return true;
		if (!(starting && "hjkl".includes(command)) && !reader.move(laid.plain, command, count)) return false;
		this.readingIn = column;
		const row = reader.cursor!.row;
		const room = Math.max(1, laid.room);
		let first = laid.first;
		if ("hjkl".includes(command)) {
			if (row < first + READ_MARGIN) first = Math.max(0, row - READ_MARGIN);
			else if (row >= first + room - READ_MARGIN) first = row - room + 1 + READ_MARGIN;
		} else if (row < first + room / 4 || row >= first + (room * 3) / 4) first = Math.max(0, row - Math.floor(room / 2));
		this.shift[column] += first - laid.first;
		return true;
	}

	private commentHere(): void {
		const column = this.readColumn();
		const laid = column && this.layout[column];
		if (!laid || !reader.cursor) return;
		const existing = notes.at(reader.cursor, true);
		const picked = existing ? undefined : reader.selection(laid.plain);
		const note = existing ?? (picked && notes.open(picked.text, picked.spans));
		if (!note) return;
		noteBox()?.open(notes, note);
	}

	private frame(line: string): string {
		this.chrome.add(line);
		return line;
	}

	private draw(width: number): string[] {
		const { theme } = this;
		this.chrome.clear();
		this.input.shape?.();
		const now = Date.now();
		const height = Math.max(10, this.tui.terminal.rows);
		const place = this.place;
		const thread = this.open();
		const rule = theme.fg("borderMuted", " │ ");
		const left = Math.max(16, Math.min(24, Math.floor(width * 0.2)));

		// Reserve the badge's width first: long agent names must not push it off the sidebar.
		const counted = (label: string, count: number, suffix = "") => {
			const tail = (count ? theme.fg("accent", `  ● ${count}`) : "") + suffix;
			return truncateToWidth(label, Math.max(0, left - visibleWidth(tail)), "…") + tail;
		};
		// The left column: the project, then the places, the open one lit.
		const rows = this.places.map((row, i) => {
			const on = i === this.at;
			let line: string;
			if ("head" in row) line = counted(theme.fg("dim", row.head), row.makes === "dm" ? unseen(this.chat, "you").length : 0, row.makes ? theme.fg("accent", "  +") : "");
			else if ("draft" in row) line = `  ${this.named(row.draft)}${this.drafts.has(`to ${row.draft}`) ? theme.fg("dim", "  ✎") : ""}`;
			else if ("fold" in row) line = theme.fg("dim", `${this.others ? "▾" : "▸"} Between agents  ${row.fold}`);
			else if ("dm" in row) {
				const unread = unseen(this.chat, "you", row.dm).length;
				const names = membersOf(row.dm).filter((name) => name !== "you").map((name) => this.named(name)).join(", ");
				line = counted(`  ${names}`, unread, this.drafts.has(`@${row.dm.id}`) ? theme.fg("dim", "  ✎") : "");
			}
			else {
				const waiting = this.chat.threads.filter((one) => one.task && one.channel === row.channel && this.chat.state(one, now) === "blocked").length;
				const unread = this.unread(row);
				line = `  ${theme.fg("dim", "#")} ${row.channel}${waiting ? `  ${theme.fg("warning", `⚑ ${waiting}`)}` : ""}${unread ? `  ${theme.fg("accent", `● ${unread}`)}` : ""}${this.drafts.has(`#${row.channel}`) ? theme.fg("dim", "  ✎") : ""}`;
			}
			if (!on) return line;
			// Among the channels the picked place is where the keys go: a bar before it, and the row lit. Inside it, it is only named as the open one.
			if (this.side !== "channels" || this.asking) return theme.bold(line);
			return theme.bg("selectedBg", truncateToWidth(theme.bold(line.startsWith(" ") ? `${theme.fg("accent", "▌")}${line.slice(1)}` : line), left, "…", true));
		});
		// Under the places, at the bottom of the column: the agents that are running.
		const people = this.people(now, Math.floor((height - 2) / 2));
		const room = height - 2 - people.length;
		const first = Math.max(0, Math.min(this.at - Math.floor(room / 2), rows.length - room));
		const sidebar = this.column(theme.bold(this.title), rows.slice(first), people, left, height);
		const overThread = (from: number, to: number, owners: number[], lines: string[]) => ({ from, to, lines, pick: (row: number) => this.pickReply(owners[row] ?? -1), move: (by: number) => this.moveReply(by) });
		this.regions = [{ from: 0, to: left, pick: (row) => void (row < room && this.pickPlace(first + row, true)), move: (by) => this.movePlace(by) }];

		// The names offered for a tag stand above the box that is being written in.
		const offers = this.offers();
		this.offer = Math.max(0, Math.min(this.offer, offers.length - 1));
		const offered = offers.length ? [`  ${offers.map((name, i) => (i === this.offer ? theme.bold(theme.fg("accent", `@${name}`)) : theme.fg("dim", `@${name}`))).join("  ")}`] : [];
		const failed = this.note ? [`  ${theme.fg("error", this.note.split("\n")[0] ?? "")}`] : [];
		if (notes.pending.length && this.side !== "channels" && !this.asking) offered.unshift(notes.chipLine(theme as any, width));

		const rest = width - left - 3;
		// Making something: the box asks for the channel's name, or for who the message is to.
		if (this.asking) {
			const asked = this.column(theme.bold(this.asking === "channel" ? "New channel" : "New direct message"), [], [...failed, ...offered, ...this.box(this.asking === "channel" ? "Name" : "To", rest, true)], rest, height);
			return sidebar.map((line, i) => `${line}${rule}${asked[i]}`);
		}
		// A direct message that has no first message yet: only who it is to, and the box.
		if ("draft" in place) {
			const drafted = this.faded(this.column(theme.bold(place.draft), [], [...failed, ...offered, ...this.box("Message", rest, this.side !== "channels")], rest, height));
			return sidebar.map((line, i) => `${line}${rule}${drafted[i]}`);
		}
		// On the fold there is nothing to read and nowhere to write.
		if ("fold" in place) {
			const empty = this.column(theme.fg("dim", "What agents say to each other directly"), [], [], rest, height);
			return sidebar.map((line, i) => `${line}${rule}${empty[i]}`);
		}
		const channel = "channel" in place ? place.channel : "";
		const beside = thread && channel && width >= THREE_COLUMNS;
		// A direct message, or a thread with no room beside its channel, takes the middle.
		if (thread && !beside) {
			const head = thread.dm ? theme.bold(membersOf(thread).filter((name) => name !== "you").join(", ")) : this.threadHead(thread);
			const foot = [...this.typing(this.chat.typingAt({ on: thread.id }, now)), ...failed, ...offered, ...this.box(thread.dm ? "Message" : "Message thread", rest, this.side !== "channels")];
			const said = this.threadLines(thread, rest, Math.max(1, height - 2 - foot.length), now);
			const middle = this.lit(this.column(head, said, foot, rest, height), left + 3, rest);
			this.columns.set("thread", { x: left + 3, width: rest });
			this.regions.push(overThread(left + 3, width, this.owners, said));
			return sidebar.map((line, i) => `${line}${rule}${middle[i]}`);
		}
		const mid = beside ? Math.floor((rest - 3) * 0.56) : rest;
		const middleFoot = [...this.typing(this.chat.typingAt({ channel }, now)), ...(beside ? [] : [...failed, ...offered]), ...this.box(`Message #${channel}`, mid, !beside && this.side !== "channels", !beside)];
		const stream = this.streamLines(mid, Math.max(1, height - 2 - middleFoot.length), now);
		const inIt = this.chat.members(channel).filter((name) => name !== "you").map((name) => inked(theme, this.colorOf(name), name)).join("  ");
		const middle = this.lit(this.column(`${theme.bold(`# ${channel}`)}${inIt ? `   ${inIt}` : ""}`, stream, middleFoot, mid, height), left + 3, mid);
		const messages = this.owners;
		this.columns.set("messages", { x: left + 3, width: mid });
		this.regions.push({ from: left + 3, to: left + 3 + mid, lines: stream, pick: (row, twice) => this.pickMessage(messages[row] ?? -1, twice), move: (by) => this.moveMessage(by) });
		if (!beside || !thread) return sidebar.map((line, i) => `${line}${rule}${middle[i]}`);
		const right = rest - 3 - mid;
		const foot = [...this.typing(this.chat.typingAt({ on: thread.id }, now)), ...failed, ...offered, ...this.box("Message thread", right, true)];
		const replies = this.threadLines(thread, right, Math.max(1, height - 2 - foot.length), now);
		const beside_ = this.lit(this.column(this.threadHead(thread), replies, foot, right, height), left + 6 + mid, right);
		this.columns.set("thread", { x: left + 6 + mid, width: right });
		this.regions.push(overThread(left + 6 + mid, width, this.owners, replies));
		return sidebar.map((line, i) => `${line}${rule}${middle[i]}${rule}${beside_[i]}`);
	}

	// ── moving ──────────────────────────────────────────────────────────────

	/** To another place: the next one that is not a heading; at either end, stay. */
	private movePlace(by: number): void {
		const step = Math.sign(by);
		let next = this.at + step;
		while (this.places[next] && "head" in this.places[next]!) next += step;
		if (step && this.places[next]) this.pickPlace(next);
	}

	/** Move to a place among the channels. With `into`, a click, also go into it: that is choosing it. */
	private pickPlace(index: number, into = false): void {
		const place = this.places[index];
		// A click on a heading that makes something starts making it.
		if (place && "head" in place && place.makes && into) return this.ask(place.makes);
		if (!place || "head" in place) return;
		// A click on the fold opens and closes it, like going into it does.
		if ("fold" in place && (into || this.at === index)) {
			this.at = index;
			return this.fold();
		}
		this.at = index;
		this.side = "channels";
		this.message = -1;
		this.shift = { messages: 0, thread: 0 };
		this.read();
		if (into) this.enter();
	}

	/** Start making a channel or a direct message: the box asks for what it needs. */
	private ask(what: "channel" | "dm"): void {
		this.asking = what;
		this.side = "channels";
		this.sync();
		this.input.setValue("");
		this.input.write?.();
	}

	/** Go to the direct messages with an agent: the conversation there is, or a draft of one until its first message. */
	private writeTo(name: string): void {
		this.asking = undefined;
		if (!this.agents().includes(name)) return void (this.note = `No agent is named ${name}.`);
		this.draft = name;
		this.refresh();
		const at = this.places.findIndex((row) => ("dm" in row && membersOf(row.dm).includes("you") && membersOf(row.dm).includes(name)) || ("draft" in row && row.draft === name));
		if (at !== -1) this.at = at;
		this.side = "thread";
		this.reply = -1;
	}

	/** Make the channel the box names: its name first, then who is in it. Then go into it. */
	private makeChannel(): void {
		const [name = "", ...members] = this.input.getValue().trim().toLowerCase().split(/\s+/).map((word) => word.replace(/^[#@]/, ""));
		this.input.setValue("");
		this.asking = undefined;
		if (!name) return;
		this.run(() => this.actions.channel(name, members));
		const at = this.places.findIndex((row) => "channel" in row && row.channel === name);
		if (at === -1) return;
		this.at = at;
		this.enter();
	}

	/** List the direct messages between agents, or fold them away again. */
	private fold(): void {
		this.others = !this.others;
		this.refresh();
	}

	/**
	 * Move through a list that starts with nothing picked, its newest in view: up picks the newest and
	 * goes back from there; down past the newest picks nothing again. Returns what is picked now.
	 */
	private step(picked: number, by: number, count: number): number {
		if (!count) return -1;
		if (picked < 0) return by < 0 ? count - 1 : -1;
		const next = picked + by;
		return next >= count ? -1 : Math.max(0, next);
	}

	private moveMessage(by: number): void {
		// From the channels, the wheel goes into the messages.
		this.side = "messages";
		this.message = this.step(this.message, by, this.stream().length);
		this.reply = -1;
		this.shift = { messages: 0, thread: 0 };
	}

	/** Pick a message of the open channel; picked already, or clicked twice, open its thread. */
	private pickMessage(index: number, twice = false): void {
		const thread = this.stream()[index];
		if (!thread) return;
		const again = twice || (this.side === "messages" && this.message === index);
		this.message = index;
		this.side = again ? "thread" : "messages";
		this.reply = -1;
		this.shift = { messages: 0, thread: 0 };
	}

	private moveReply(by: number): void {
		const thread = this.open();
		if (!thread) return;
		this.side = "thread";
		this.reply = this.step(this.reply, by, thread.replies.length + 1);
		this.shift.thread = 0;
	}

	private pickReply(index: number): void {
		if (index < 0 || !this.open()) return;
		this.side = "thread";
		this.reply = index;
		this.shift.thread = 0;
	}

	private copy(text: string): void {
		this.note = "";
		this.copied = !!text;
		if (text) this.actions.copy(text);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		// Marking text is mine, not the terminal's or pi's: it starts in the messages or in a thread, and stays in that column.
		if (event.type === "press" && event.button === "left") {
			const under = this.regions.find((one) => one.lines && event.x >= one.from && event.x < one.to && event.y >= 2 && event.y - 2 < one.lines.length);
			this.marked = under ? { from: under.from, anchor: [event.y - 2, event.x - under.from], focus: [event.y - 2, event.x - under.from] } : undefined;
			return { handled: true };
		}
		if (event.type === "drag" || event.type === "release") {
			const column = this.regions.find((one) => one.from === this.marked?.from);
			if (!this.marked || !column?.lines) return { handled: true };
			const width = column.to - column.from;
			if (event.type === "drag") this.marked.focus = [Math.max(0, Math.min(event.y - 2, column.lines.length - 1)), Math.max(0, Math.min(event.x - column.from, width - 1))];
			else if (`${this.marked.anchor}` === `${this.marked.focus}`) this.marked = undefined;
			else this.copy(this.markedText(width));
			return { handled: true, render: true };
		}
		const region = this.regions.find((one) => event.x >= one.from && event.x < one.to);
		if (!region) return undefined;
		// The columns' rows start under their heading and the gap below it.
		if (event.type === "wheel") region.move(Math.sign(event.wheelDelta ?? 0));
		else if (event.type === "click" && event.button === "left") {
			// A click on a code box copies its code; anywhere else it picks what is there.
			const at = (region.lines?.[event.y - 2] ?? "").indexOf(CODE);
			const code = at === -1 ? undefined : this.codes[Number.parseInt(region.lines![event.y - 2]!.slice(at + CODE.length), 10)];
			if (code === undefined) region.pick(event.y - 2, (event.clickCount ?? 1) > 1);
			else this.copy(code);
		}
		else return undefined;
		this.sync();
		this.tui.requestRender();
		return { handled: true };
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

	/** Go into the open place: a direct message is its thread; a channel is its messages. Nothing is picked there yet. */
	private enter(): void {
		if ("fold" in this.place) return this.fold();
		if ("dm" in this.place || "draft" in this.place) {
			this.side = "thread";
			this.reply = -1;
			return;
		}
		// An empty channel can be gone into as well: that is how its first message is written.
		this.message = -1;
		this.side = "messages";
	}

	/** Say what is typed: in a thread it is a reply; anywhere else, a new message in the open channel. */
	private send(): void {
		const typed = this.input.getValue().replaceAll(BREAK, "\n").trim();
		const place = this.place;
		const ready = "draft" in place ? [] : notes.ready;
		if ((!typed && !ready.length) || "fold" in place) return;
		const thread = this.open();
		this.input.setValue("");
		// The first message of a direct message makes the conversation.
		if ("draft" in place) {
			this.run(() => this.actions.dm(place.draft, typed));
			return this.writeTo(place.draft);
		}
		const text = ready.length ? notes.compose(typed, ready) : typed;
		notes.markSent(ready);
		this.run(() => this.actions.say(text, thread?.id, thread || !("channel" in place) ? undefined : place.channel));
		// What I said is the newest, and in view: nothing is picked.
		if (thread) this.reply = -1;
		else this.message = -1;
		this.shift = { messages: 0, thread: 0 };
	}

	handleInput(data: string): void {
		this.key(data);
		if (reader.active && this.readColumn() !== this.readingIn) reader.stop();
		this.sync();
		this.tui.requestRender();
	}

	/** Close the screen, with what is typed put away for the next time. */
	private shut(): void {
		this.input.release?.();
		this.sync(true);
		this.closed = true;
		this.close();
	}

	private key(data: string): void {
		const cancel = this.keys.matches(data, "tui.select.cancel");
		const confirm = this.keys.matches(data, "tui.select.confirm");
		this.note = "";
		this.copied = false;
		this.marked = undefined;
		if (cancel && this.side !== "channels" && this.input.busy?.()) return this.input.handleInput(data);
		// Making a channel or a direct message: the box takes every key until enter or escape.
		if (this.asking) {
			const offered = this.offers();
			if (cancel) {
				this.asking = undefined;
				this.input.setValue("");
			} else if (offered.length && (matchesKey(data, "tab") || this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.down"))) {
				if (matchesKey(data, "tab")) this.take(offered[this.offer] ?? offered[0]!);
				else this.offer = (this.offer + (this.keys.matches(data, "tui.select.up") ? -1 : 1) + offered.length) % offered.length;
			} else if (confirm && this.asking === "dm") {
				const typedName = this.input.getValue().trim().replace(/^@/, "").toLowerCase();
				this.input.setValue("");
				this.writeTo(offered[this.offer] ?? typedName);
			} else if (confirm) this.makeChannel();
			else this.input.handleInput(data);
			this.tui.requestRender();
			return;
		}
		// Among the channels nothing is being written, whatever was left in the box.
		const typed = this.side === "channels" ? "" : this.input.getValue().trim();
		const place = this.place;
		if (this.side === "channels" && (data === "n" || data === "m")) {
			this.ask(data === "n" ? "channel" : "dm");
			this.tui.requestRender();
			return;
		}
		// While names are offered for a tag, the keys that move pick among them, and enter or tab takes one.
		const offers = this.offers();
		if (offers.length && (confirm || matchesKey(data, "tab") || this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.down"))) {
			if (confirm || matchesKey(data, "tab")) this.take(offers[this.offer] ?? offers[0]!);
			else this.offer = (this.offer + (this.keys.matches(data, "tui.select.up") ? -1 : 1) + offers.length) % offers.length;
			this.tui.requestRender();
			return;
		}
		if ((cancel && this.side === "channels") || (this.toggle && matchesKey(data, this.toggle))) return this.shut();
		// Half a page up or down in what is being read: the thread or direct message that is open, or the channel.
		if (matchesKey(data, "ctrl+u") || matchesKey(data, "ctrl+d")) {
			const half = Math.max(3, Math.floor(this.tui.terminal.rows / 2) - 3);
			this.shift[this.open() ? "thread" : "messages"] += matchesKey(data, "ctrl+u") ? -half : half;
			return;
		}
		// A new line in what is being written; pasted text keeps its lines the same way.
		if (this.side !== "channels" && (matchesKey(data, "shift+enter") || matchesKey(data, "alt+enter"))) return this.input.handleInput(BREAK);
		if (this.side !== "channels" && data.includes("\x1b[200~")) return this.input.handleInput(data.replace(/\r\n|\r|\n/g, BREAK));
		const thread = this.open();
		const state = thread?.task ? this.chat.state(thread, Date.now()) : undefined;
		const up = this.keys.matches(data, "tui.select.up");
		const down = this.keys.matches(data, "tui.select.down");
		const into = matchesKey(data, "ctrl+enter") || matchesKey(data, "ctrl+l") || matchesKey(data, "tab");
		if (cancel || matchesKey(data, "ctrl+h")) {
			// Out: from a thread to its channel's messages, from there (or a direct message) to the channels.
			if (this.side !== "channels") this.side = this.side === "thread" && "channel" in place ? "messages" : "channels";
			// A draft that was left without a first message is dropped.
			if (this.side === "channels" && this.draft && !this.input.getValue().trim()) {
				this.draft = undefined;
				this.refresh();
			}
		} else if (confirm && (typed || (this.side !== "channels" && notes.ready.length)) && !into) {
			this.send();
		} else if (thread && state === "blocked" && confirm && !thread.options.length) {
			this.run(() => this.actions.unblock(thread.id));
		} else if (confirm || into) {
			// In: a channel's messages, then the picked message's thread.
			if (this.side === "channels") this.enter();
			else if (this.side === "messages" && this.stream()[this.message]) {
				this.side = "thread";
				this.reply = -1;
			}
		} else if (up || down) {
			const step = up ? -1 : 1;
			if (this.side === "channels") this.movePlace(step);
			else if (this.side === "messages") this.moveMessage(step);
			else this.moveReply(step);
		} else if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) {
			// A handful at a time, among the replies of a thread or the messages of a channel.
			const jump = matchesKey(data, "pageUp") ? -5 : 5;
			if (this.side === "thread") this.moveReply(jump);
			else if (this.side === "messages") this.moveMessage(jump);
		} else if (thread && state && isOpen(state) && matchesKey(data, "ctrl+x")) {
			this.run(() => this.actions.cancel(thread.id));
		} else if (thread && state && !isOpen(state) && matchesKey(data, "ctrl+r")) {
			this.run(() => this.actions.reopen(thread.id));
		} else if (thread && state === "blocked" && !typed && /^[1-9]$/.test(data) && thread.options[Number(data) - 1]) {
			this.run(() => this.actions.unblock(thread.id, thread.options[Number(data) - 1]));
		} else if (this.side !== "channels") {
			// Among the channels there is nothing to write in: going into one comes first.
			this.input.handleInput(data);
		}
		this.tui.requestRender();
	}
}
