// The chat as a screen of its own in pi, laid out the way Slack is. chat.ts opens it for
// /chat over the whole terminal.
//
//   left     the channels, then my direct messages, then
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
//   1-9             decide a blocked task; with more than nine choices, type /pick N and Enter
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

import { getAgentDir, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { type Component, Editor, type Focusable, getPngDimensions, Image, type KeyId, type MarkdownTheme, matchesKey, sliceByColumn, stripTerminalSequences, type TUI, type TuiMouseEvent, type TuiMouseEventResult, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { readDisplayName } from "./display-name.ts";
import { draftPaste, DraftViewport, draftWidth } from "./draft-box.ts";
import { unseen } from "./chat-act.ts";
import { type Chat, EVERYONE, isOpen, MAIN, membersOf, nameOf, type State, type Thread } from "./chat.ts";
import { NOTE_BOX, type NoteBox, Notes, type ReadTarget } from "./notes.ts";
import { authorLine, badge, clipPicture, CodeBoxes, inked, MessageBody, type Paint } from "./message-body.ts";
import { BODY_MARK, GLUED, Reader } from "./reader.ts";
import { COPIED_LABEL } from "./live.ts";
import { shortcut } from "./shortcuts.ts";

export { inked, type Paint } from "./message-body.ts";
export interface TypingBox extends Pick<Editor, "focused" | "getExpandedText" | "setText" | "handleInput" | "insertTextAtCursor" | "render"> {
	busy?(): boolean;
	modeLabel?(): string;
	shape?(): void;
	startWriting?(): void;
	release?(): void;
	readWith?(target: ReadTarget): void;
	fresh?(): TypingBox;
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
	say(text: string, id?: number, channel?: string): string | Promise<string>;
	/** Make a channel with these members beside me. */
	channel(name: string, members: string[]): string | Promise<string>;
	/** Say `text` to one agent directly. */
	dm(name: string, text: string): string | Promise<string>;
	/** How far I have read in each channel and thread, as kept from the last time. */
	marks(): Record<string, number> | undefined;
	/** Keep how far I have read. */
	mark(marks: Record<string, number>): void;
	/** Put text on the clipboard. */
	copy(text: string): void;
	vocab?(): void;
	/** I have read the messages at these places in the chat. */
	seen(seqs: number[]): void;
	/** The picture kept under this file name, as base64 PNG; undefined when the file is gone. */
	figure(name: string): string | undefined;
	unblock(id: number, choice?: string): string | Promise<string>;
	reopen(id: number): string | Promise<string>;
	cancel(id: number): string | Promise<string>;
}

const MARK: Record<State, [mark: string, color: string]> = {
	blocked: ["⚑", "warning"],
	claimed: ["▶", "accent"],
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

/** The mark of the program an agent runs in: pi, Claude Code, Codex, Antigravity. It stands before the agent's name among the direct messages. */
const HARNESS: Record<string, string> = { pi: "π", claude: "✻", codex: "⬡", agy: "Λ" };

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** The day something was said, as it is called today: Today, Yesterday, or its date. */
function day(at: number, now: number): string {
	const ago = Math.round((midnight(now) - midnight(at)) / 86_400_000);
	return ago === 0 ? "Today" : ago === 1 ? "Yesterday" : new Date(at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

const VOCAB = shortcut("vocab", "alt+w");
const BODY_ROW = /\x1b_chat:row:(\d+)\x07/g;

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
export type ChatDrafts = Map<string, { text: string; notes: Notes }>;
const READ_MARGIN = 2;
const MESSAGE_START = "\x1b]133;A\x07";
const noteBox = () => (globalThis as any)[NOTE_BOX] as NoteBox | undefined;
type Column = "messages" | "thread";
/** How many rows a picture may take: enough to read, and a message with one still fits on a screen. */
const PICTURE_ROWS = 14;

export class ChatScreen implements Component, Focusable {
	private readonly tui: Screen;
	private readonly theme: Paint;
	private readonly displayName = readDisplayName(getAgentDir());
	private readonly keys: Keys;
	private readonly actions: ChatActions;
	private readonly title: string;
	private readonly drafts: ChatDrafts;
	private notes = new Notes(reader);
	private readonly close: () => void;
	/** The key that opened the screen, which also closes it. */
	private readonly toggle: KeyId | undefined;
	/** How Markdown is drawn, and what was drawn already: a message is laid out once per width, not on every key. */
	private readonly markdown: MarkdownTheme;
	private readonly bodies = new Map<string, MessageBody>();
	private readonly usedBodies = new Set<string>();
	/** Send clicks on a vocabulary term back to its Markdown row, even after scrolling and wrapping. */
	private bodyRows: { body: MessageBody; y: number; width: number; height: number; indent: number }[] = [];
	private boxes = new CodeBoxes();
	/** The pictures drawn so far, by file and width, and how many rows each line that starts one covers. */
	private readonly pictures = new Map<string, Image>();
	private readonly pictureRows = new Map<string, { rows: number; height: number }>();
	/** How high each picture is, in its own pixels. */
	private readonly heights = new Map<string, number>();
	private input: TypingBox;
	private readonly readTarget: ReadTarget;
	private readonly viewport = new DraftViewport();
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
	private readonly marks: Record<string, number>;
	/** Keep the "new" divider where it was on entry, even after saving the read mark. */
	private firstNew: number | undefined;
	/** Where what is in the box was typed. */
	private writing: string | undefined;
	private closed = false;
	/** How many lines each column is moved from where it would stand, by ctrl+u and ctrl+d. Picking something puts it back. */
	private shift = { messages: 0, thread: 0 };
	private layout: Partial<Record<Column, { plain: string[]; first: number; room: number; expand?: () => void }>> = {};
	private columns = new Map<Column, { x: number; width: number }>();
	private chipRow = -1;
	private readingIn: Column | undefined;

	constructor(tui: Screen, theme: Paint, keys: Keys, actions: ChatActions, title: string, close: () => void, markdown: MarkdownTheme, toggle?: KeyId, drafts: ChatDrafts = new Map(), box?: TypingBox, threadId?: number) {
		this.drafts = drafts;
		this.input = box ?? new Editor(tui as TUI, { borderColor: text => text, selectList: getSelectListTheme() });
		reader.stop();
		const target: ReadTarget = {
			get active() {
				return reader.active;
			},
			get jumping() { return !!reader.jump; },
			read: (command, count) => this.readKey(command, count),
			cancelSelection: () => reader.cancelSelection(),
			stop: () => reader.stop(),
			jumpKey: data => {
				const column = this.readColumn();
				if (!column) return reader.cancelJump();
				this.layout[column]?.expand?.();
				const laid = this.layout[column], at = this.columns.get(column);
				if (!laid || !at) return reader.cancelJump();
				this.readingIn = column;
				reader.jumpKey(data, laid.plain, laid.first, laid.room, at.width);
				return true;
			},
		};
		this.readTarget = target;
		this.input.readWith?.(target);
		this.markdown = markdown;
		this.toggle = toggle;
		this.tui = tui;
		this.theme = theme;
		this.keys = keys;
		this.actions = actions;
		this.title = title;
		this.close = close;
		this.chat = actions.read();
		this.marks = actions.marks() ?? {};
		this.refresh();
		if (threadId !== undefined) {
			const thread = this.chat.find(threadId);
			if (thread?.task) {
				this.pickPlace(this.channelIndex(thread.channel), true);
				this.pickMessage(this.stream().findIndex(post => post.id === threadId), true);
			} else this.pickPlace(this.places.findIndex(row => "dm" in row && row.dm.id === threadId), true);
			this.sync();
			return;
		}
		// Open among the channels, on the one where something waits for me if there is one. Nothing is gone into for me.
		const now = Date.now();
		const waiting = this.chat.threads.find((thread) => thread.task && this.chat.state(thread, now) === "blocked");
		if (waiting) this.at = this.channelIndex(waiting.channel);
	}

	get focused(): boolean {
		return this.input.focused;
	}

	set focused(value: boolean) {
		if (!value) this.marked = undefined;
		this.input.focused = value;
	}

	private get place(): Place {
		return this.places[this.at] ?? { channel: MAIN };
	}

	// A draft edit changes neither the channel history nor its badges. Refresh on chat events and read marks.
	private readonly channels = new Map<string, { posts: Thread[]; newest: number; waiting: number; unread: number }>();
	private channel(name: string) {
		const cached = this.channels.get(name);
		if (cached) return cached;
		const posts = this.chat.threads.filter(thread => !thread.dm && thread.channel === name);
		const summary = { posts, newest: 0, waiting: 0, unread: 0 };
		for (const post of posts) {
			summary.newest = Math.max(summary.newest, post.seq, post.settled);
			if (post.task && post.base === "blocked") summary.waiting++;
			summary.unread += this.unread(post);
		}
		this.channels.set(name, summary);
		return summary;
	}

	/** The open channel's messages and tasks, oldest first. */
	private stream(): Thread[] {
		const place = this.place;
		return "channel" in place ? this.channel(place.channel).posts : [];
	}

	/** The thread that is open: a direct message, or the message opened in a channel. What is typed goes there. */
	private open(): Thread | undefined {
		const place = this.place;
		if ("dm" in place) return place.dm;
		return this.side === "thread" ? this.stream()[this.message] : undefined;
	}

	private channelIndex(channel: string): number {
		return this.places.findIndex(row => "channel" in row && row.channel === channel);
	}

	/** Take the chat as it is now, keeping what is open. */
	refresh(): void {
		let was = this.place;
		const picked = this.message < 0 ? undefined : this.stream()[this.message]?.id;
		this.chat = this.actions.read();
		this.channels.clear();
		// Direct messages with me come first; what agents say to each other directly is theirs, and stays folded.
		const dms = this.chat.threads.filter((thread) => thread.dm);
		const mine = dms.filter((thread) => membersOf(thread).includes("you"));
		const theirs = dms.filter((thread) => !membersOf(thread).includes("you"));
		// Delivery can finish while the next private message is already being typed.
		for (const dm of mine) {
			const name = membersOf(dm).find(member => member !== "you");
			if (!name) continue;
			const before = `to ${name}`, after = `@${dm.id}`;
			if (this.writing === before) this.writing = after;
			if ("draft" in was && was.draft === name) was = { dm };
			const saved = this.drafts.get(before);
			if (saved && !this.drafts.has(after)) {
				this.drafts.set(after, saved);
				this.drafts.delete(before);
			}
			if (name === this.draft) this.draft = undefined;
		}
		this.places = [
			{ head: "Channels", makes: "channel" },
			...[MAIN, ...this.chat.channels.keys()].map((channel) => ({ channel })),
			{ head: "" },
			{ head: "Direct messages", makes: "dm" },
			...mine.map((dm) => ({ dm })),
			...(this.draft ? [{ draft: this.draft }] : []),
			...(theirs.length ? [{ head: "" }, { fold: theirs.length }, ...(this.others ? theirs.map((dm) => ({ dm })) : [])] : []),
		];
		const found = "channel" in was ? this.channelIndex(was.channel) : this.places.findIndex(row =>
			("dm" in row && "dm" in was && row.dm.id === was.dm.id) || ("fold" in row && "fold" in was) || ("draft" in row && "draft" in was));
		this.at = found !== -1 ? found : 1;
		// The picked message stays picked while others arrive; with none picked, none is, and the newest shows.
		this.message = picked === undefined ? -1 : this.stream().findIndex((thread) => thread.id === picked);
		this.reply = Math.min(this.reply, this.open()?.replies.length ?? -1);
		this.sync();
		this.tui.requestRender();
	}

	invalidate(): void {
		this.bodies.clear();
		this.boxes = new CodeBoxes();
	}

	/** What a place's unsent message is kept under. */
	private keyOf(place: Place): string | undefined {
		return "channel" in place ? `#${place.channel}` : "dm" in place ? `@${place.dm.id}` : undefined;
	}

	/** Whether something was said by someone else after `mark`. */
	private isNew(said: Said, mark: number): boolean {
		return said.seq > mark && nameOf(said.by) !== "you";
	}

	/** Older #channel marks covered replies too. Keep them as a baseline, never advance them. */
	private lastRead(key: string, channel: string): number {
		return this.marks[key] ?? this.marks[`#${channel}`] ?? this.marks[""] ?? 0;
	}

	private threadMark(thread: Thread): number {
		return this.lastRead(`thread ${thread.id}`, thread.channel);
	}

	/** A post, and how a task ended, stand in the channel itself: seen there or in the thread. */
	private postMark(thread: Thread): number {
		return Math.max(this.threadMark(thread), this.lastRead(`channel ${thread.channel}`, thread.channel));
	}

	private newPost(thread: Thread): boolean {
		return this.isNew(thread, this.postMark(thread));
	}

	private newReplies(thread: Thread): number {
		const mark = this.threadMark(thread);
		return thread.replies.filter(reply => this.isNew(reply, mark)).length;
	}

	private hasResult(thread: Thread): boolean {
		return !!thread.outcome && (thread.base === "completed" || thread.base === "failed" || thread.base === "blocked");
	}

	private newResult(thread: Thread): boolean {
		return this.hasResult(thread) && thread.settled > this.postMark(thread) && nameOf(thread.settledBy ?? "") !== "you";
	}

	/** What a thread adds to its channel's count. Replies count only where I wrote or was named: what agents say to each other does not wait for me. */
	private unread(thread: Thread): number {
		const mine = [thread, ...thread.replies].some((said) => nameOf(said.by) === "you" || said.to.includes("you"));
		return Number(this.newPost(thread)) + Number(this.newResult(thread)) + (mine ? this.newReplies(thread) : 0);
	}

	/** Only the active destination is read, never a preview or the column beside a thread. */
	private readOpen(target: string, entering: boolean): void {
		const place = this.place;
		const thread = this.open();
		if (thread?.dm && membersOf(thread).includes("you")) {
			const seqs = unseen(this.chat, "you", thread);
			if (entering) this.firstNew = seqs[0];
			if (seqs.length) this.actions.seen(seqs);
			return;
		}
		if (!thread && !("channel" in place)) return;
		const channel = "channel" in place ? place.channel : "";
		const key = thread ? target : `channel ${channel}`;
		const mark = this.lastRead(key, channel);
		let newest: number;
		if (thread) {
			if (entering) {
				const root = thread.dm ? this.isNew(thread, mark) : this.newPost(thread) || this.newResult(thread);
				this.firstNew = root ? thread.seq : thread.replies.find(reply => this.isNew(reply, mark))?.seq;
			}
			newest = Math.max(thread.replies.at(-1)?.seq ?? thread.seq, thread.settled);
		} else {
			const summary = this.channel(channel);
			if (entering) this.firstNew = summary.posts.find(post => this.newPost(post) || this.newResult(post))?.seq;
			newest = summary.newest;
		}
		if (newest > mark) {
			this.marks[key] = newest;
			this.channels.delete(channel);
			this.actions.mark(this.marks);
		}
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
		const now = closing ? undefined : this.target();
		const entering = now !== this.writing;
		if (entering) {
			// A comment and its quote belong to the same destination as the draft.
			reader.stop();
			this.layout = {};
			if (this.writing) {
				const text = this.input.getExpandedText();
				if (text.trim() || this.notes.pending.length) this.drafts.set(this.writing, { text, notes: this.notes });
			}
			// setText is undoable in Pi. Neither undo stack, a pending Vim operation nor
			// an in-flight dictation may follow a draft into another conversation.
			if (!closing) {
				const focused = this.input.focused;
				this.input.release?.();
				this.input = this.input.fresh?.() ?? new Editor(this.tui as TUI, { borderColor: text => text, selectList: getSelectListTheme() });
				this.input.readWith?.(this.readTarget);
				this.input.focused = focused;
			}
			this.writing = now;
			const saved = now ? this.drafts.get(now) : undefined;
			this.notes = saved?.notes ?? new Notes(reader);
			this.input.setText(saved?.text ?? "");
			if (now) this.drafts.delete(now);
			this.firstNew = undefined;
		}
		if (now) this.readOpen(now, entering);
	}

	/** A line across a column with a word in it: in the middle for a day, at the end for "new". */
	private rule(label: string, width: number, fresh: boolean): string {
		const { theme } = this;
		const line = Math.max(0, width - label.length - 3);
		if (fresh) return theme.fg("accent", `${"─".repeat(line)} ${label}`);
		const before = Math.floor(line / 2);
		return `${theme.fg("borderMuted", "─".repeat(before))} ${theme.fg("dim", label)} ${theme.fg("borderMuted", "─".repeat(line - before))}`;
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

	/** The profile a subagent was started with; nothing for me, for a pi I started myself, or when its name says it already. */
	private roleOf(name: string): string {
		const profile = this.chat.agents.get(name)?.profile ?? "";
		return profile === name ? "" : profile;
	}

	/** An agent in the line under a task: its name in its colour, and in italics like the dim words around it. */
	private inLine(name: string): string {
		const ink = inked(this.theme, this.colorOf(name), name);
		return this.theme.italic?.(ink) ?? ink;
	}

	private body(text: string, width: number, indent = 0): string[] {
		this.usedBodies.add(text);
		let body = this.bodies.get(text);
		if (!body) {
			body = new MessageBody(text, this.theme, this.markdown, this.boxes, undefined, undefined, true);
			this.bodies.set(text, body);
		}
		const lines = body.render(width);
		const start = " ".repeat(indent);
		return lines.map((line, y) => {
			if (!line.includes("\x1b[4:3m")) return start + line;
			const row = this.bodyRows.push({ body, y, width, height: lines.length, indent }) - 1;
			return `${start}\x1b_chat:row:${row}\x07${line}`;
		});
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
		const outcome = report ? /^Outcome:\s*(\w+)[.:;,]?\s*/i.exec(one.text.trimStart()) : null;
		if (!outcome) return [head, ...this.body(one.text, width), ...this.picture(one.figure, width)];
		const failed = outcome[1]!.toLowerCase() === "failed";
		return [head, `    ${theme.fg(failed ? "error" : "success", `${failed ? "✗" : "✓"} ${outcome[1]!.toLowerCase()}`)}`, ...this.body(one.text.trimStart().slice(outcome[0].length), width)];
	}

	/** The line that says who said something, and when. */
	private who(by: string, at: number): string {
		const name = nameOf(by);
		return authorLine(this.theme, name === "you" ? this.displayName : name, this.colorOf(name), at);
	}

	/** A task, as what its author said: under their name, the task with its mark in a square, then where it stands and through whom. */
	private card(thread: Thread, width: number, now: number): string[] {
		const { theme } = this;
		const state = this.chat.state(thread, now);
		const [mark, color] = MARK[state];
		const ended = theme.fg(state === "failed" ? "error" : "dim", state);
		const holder = thread.holder && nameOf(thread.holder);
		const many = state === "blocked" && thread.options.length > 9;
		const stands =
			state === "blocked"
				? theme.fg("warning", "waits for you") + (many ? theme.fg("dim", "  /pick number") : thread.options.length ? theme.fg("dim", `  ${thread.options.map((option, i) => `${i + 1} ${option}`).join("   ")}`) : "")
				: state === "claimed" || state === "paused"
					? `${holder ? this.inLine(holder) : theme.fg("dim", "someone")}${theme.fg("dim", state === "paused" ? " is paused" : " is on it")}`
					: state === "completed" || state === "failed"
						? thread.settledBy ? `${ended}${theme.fg("dim", " by ")}${this.inLine(nameOf(thread.settledBy))}` : ended
						: thread.to.length ? theme.fg("dim", "for ") + thread.to.map((name) => this.inLine(nameOf(name))).join(theme.fg("dim", ", ")) : theme.fg("dim", "open");
		const lines = [this.who(thread.by, thread.at), `    ${badge(theme, color, mark)} ${theme.bold(thread.title)}  ${theme.fg("dim", `#${thread.id}`)}`, `        ${stands}`];
		if (this.hasResult(thread)) lines.push(...this.body(thread.outcome, width - 4, 4));
		if (many) thread.options.forEach((option, i) => lines.push(`        ${theme.fg("dim", `${i + 1} ${option}`)}`));
		if (thread.choice) lines.push(`        ${theme.fg("dim", `decided: ${thread.choice}`)}`);
		return lines;
	}

	/** A message or task of the channel, as a block with what hangs under it: how many replies. */
	private block(thread: Thread, width: number, now: number): string[] {
		const lines = thread.task ? this.card(thread, width, now) : this.said(thread, width, thread.report);
		const replies = thread.replies.length;
		const fresh = this.newReplies(thread);
		return replies ? [...lines, `    ${this.theme.fg("mdLink", `↳ ${replies} ${replies === 1 ? "reply" : "replies"}`)}${fresh ? `  ${this.theme.fg("accent", `● ${fresh} new`)}` : ""}`] : lines;
	}

	/** Blocks one under the other, as many lines as there is room for: their end, or with one picked, that one lit and in view. */
	private blocks(said: Said[], draw: (i: number) => string[], picked: number | undefined, width: number, room: number, column: Column, now: number, full = false): string[] {
		// Each block has at least an author and a blank row. Outside this window nothing
		// can reach the screen. Reading and annotations need absolute rows instead.
		const all = full || reader.active || !!reader.jump || this.notes.list.length > 0;
		const anchor = picked ?? said.length;
		const start = all ? 0 : Math.max(0, anchor - Math.ceil((room - Math.min(0, this.shift[column])) / 2));
		const stop = all ? said.length : Math.min(said.length, anchor + Math.ceil((room + Math.max(0, this.shift[column])) / 2));
		const lines: string[] = [];
		const plain: string[] = [];
		const owners: number[] = [];
		let from = 0;
		let to = 0;
		const divider = (line: string) => {
			lines.push(line, "");
			plain.push("", "");
			owners.push(-1, -1);
		};
		for (let i = start; i < stop; i++) {
			const one = said[i]!;
			if (one.at && (i === 0 || midnight(one.at) !== midnight(said[i - 1]!.at))) divider(this.rule(day(one.at, now), width, false));
			if (this.side === column && one.seq === this.firstNew) divider(this.rule("new", width, true));
			const block = draw(i);
			if (i === picked) {
				from = lines.length;
				// Light only the picked block, except rows covered by a picture.
				let pictured = 0;
				for (const line of block) {
					pictured = this.pictureRows.get(line)?.rows ?? pictured;
					lines.push(pictured-- > 0 ? line : this.theme.bg("selectedBg", truncateToWidth(line, width, "…", true)));
				}
				lines.push("");
				to = lines.length - 1;
			} else lines.push(...block, "");
			const readable = block.map(line => line.includes(BODY_MARK) ? line : "");
			const opens = readable.findIndex((line) => stripTerminalSequences(line).trim());
			if (opens !== -1) readable[opens] = `${MESSAGE_START}${readable[opens]}`;
			plain.push(...readable, "");
			owners.push(...block.map(() => i), -1);
		}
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
			lines[i + hidden] = clipPicture(line, picture, hidden, shown) ?? `    ${this.theme.fg("dim", "▣ a figure: move to it to see it")}`;
		});
		const expand = start || stop < said.length ? () => this.blocks(said, draw, picked, width, room, column, now, true) : undefined;
		this.layout[column] = { plain, first, room, expand };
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
		return [`    ${who} ${this.theme.fg("dim", `${names.length > 1 ? "are" : "is"} typing`)} ${this.theme.fg("accent", dots)}`];
	}

	/** The open channel's messages and tasks, the newest at the bottom, each with who is replying to it right now. */
	private streamLines(width: number, room: number, now: number): string[] {
		const stream = this.stream();
		this.owners = [];
		if (!stream.length) {
			delete this.layout.messages;
			return [this.theme.fg("dim", "    Nothing here yet.")];
		}
		const preview = this.side === "channels" && "channel" in this.place;
		const picked = preview || this.message < 0 ? undefined : this.message;
		return this.blocks(stream, i => {
			const thread = stream[i]!;
			return [...this.block(thread, width, now), ...this.typing(this.chat.typingAt({ on: thread.id }, now))];
		}, picked, width, room, "messages", now);
	}

	/** A thread in full: the message or the task, then every reply, each one to be picked like a message of a channel. */
	private threadLines(thread: Thread, width: number, room: number, now: number): string[] {
		const said = [thread, ...thread.replies];
		const picked = this.side === "thread" && this.reply >= 0 ? this.reply : undefined;
		return this.blocks(said, i => {
			if (i) return this.said(said[i]!, width);
			if (!thread.task) return this.said(thread, width, thread.report);
			const history = (thread.previousResults ?? []).flatMap(result => this.body(result, width));
			return [...this.card(thread, width, now), ...this.body(thread.text, width), ...history];
		}, picked, width, room, "thread", now);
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
		return lines.map((line) => (line.includes(PICTURE) ? line : this.theme.fg("dim", line.replace(/\x1b\[[0-9;:]*m/g, ""))));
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
			return `${sliceByColumn(line, 0, a, true)}\x1b[0m\x1b[7m${stripTerminalSequences(sliceByColumn(line, a, b - a, true))}\x1b[27m${sliceByColumn(line, b, Math.max(0, width - b), true)}`;
		});
	}

	/** The marked text as it is copied: each row without what fills it out, a code box without its sides, and without the indent they share. */
	private markedText(width: number): string {
		const lines = this.drawn.get(this.marked?.from ?? -1) ?? [];
		const rows = [...this.spans(width)]
			.map(([row, [a, b]]) => {
			const line = lines[row + 2] ?? "";
			const text = line.includes(PICTURE) ? "" : stripTerminalSequences(sliceByColumn(line, a, b - a, true)).trimEnd();
			return { whole: a === 0, edge: this.boxes.at(line) !== undefined && /[╮╯]\s*$/.test(stripTerminalSequences(line)), text: text.replace(/^(\s*)┆ (.*?)\s*┆$/, "$1$2") };
		}).filter((row) => !row.edge);
		const indent = Math.min(...rows.filter((row) => row.whole && row.text.trim()).map((row) => row.text.length - row.text.trimStart().length), Number.POSITIVE_INFINITY);
		return rows.map((row) => (row.whole && Number.isFinite(indent) ? row.text.slice(indent) : row.text)).join("\n").trim();
	}

	/** The box I write in: its label on the top edge, lit while it is where my typing goes. */
	private box(label: string, width: number, active: boolean, showCopy = true): string[] {
		const { theme } = this;
		const edge = (text: string) => theme.fg(active ? "accent" : "borderMuted", text);
		const space = Math.max(0, width - 2);
		if (active && reader.jump) label = reader.jump.hint;
		const copied = showCopy && this.copied && !reader.jump && space > COPIED_LABEL.length ? theme.fg("success", COPIED_LABEL) : "";
		const room = space - visibleWidth(copied);
		const top = truncateToWidth(`─ ${label} `, room, "");
		const inner = draftWidth(width);
		const rows = active ? this.viewport.body(this.input.render(inner)) : [" ".repeat(inner)];
		const mode = active ? (this.input.modeLabel?.() ?? "") : "";
		const head = edge(`╭${top}${"─".repeat(room - visibleWidth(top))}`) + copied + edge("╮");
		const bottom = edge(`╰${"─".repeat(Math.max(0, width - 2 - visibleWidth(mode)))}`) + mode + edge("╯");
		return [head, ...rows.map((row) => `${edge("│")} ${row} ${edge("│")}`), bottom];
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
			const typed = this.input.getExpandedText().trim().replace(/^@/, "").toLowerCase();
			return this.agents().filter((name) => name.startsWith(typed) && name !== typed);
		}
		const tag = this.side === "channels" && !this.asking ? undefined : /(?:^|\s)@([a-z0-9_-]*)$/i.exec(this.input.getExpandedText())?.[1]?.toLowerCase();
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
	 * Finished workers have a separate group below the active names. The current session comes first
	 * in its group, in bold, marked "here". A subagent's profile stands after its name. Both groups share the same height limit.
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
		const active: string[] = [], finished: string[] = [];
		for (const name of names) {
			const agent = this.chat.agents.get(name);
			const done = agent && this.chat.finished(agent, now);
			const role = this.roleOf(name);
			const label = (name === here ? theme.bold(this.named(name)) + theme.fg("dim", " here") : this.named(name)) + (role ? theme.fg("dim", `  ${role}`) : "");
			const mark = done ? theme.fg("success", "✓") : dot(name);
			(done ? finished : active).push(`  ${mark} ${label}`);
		}
		const rows = [""];
		if (active.length) {
			rows.push(theme.fg("dim", "Agents"));
			const room = most - rows.length - Number(finished.length > 0);
			const fit = active.length > room ? Math.max(0, room - 1) : active.length;
			rows.push(...active.slice(0, fit));
			if (fit < active.length && room) rows.push(theme.fg("dim", `  + ${active.length - fit} more`));
		}
		if (finished.length) {
			rows.push(theme.fg("dim", `Finished (${finished.length})`));
			rows.push(...finished.slice(0, most - rows.length));
		}
		return rows;
	}

	/** The agents that are running: the pis I started, and their subagents. */
	private agents(): string[] {
		return [...[...this.chat.leads.values()].filter((lead) => !lead.gone).map((lead) => lead.name), ...[...this.chat.agents.values()].filter((agent) => !agent.gone).map((agent) => agent.name)];
	}

	/** Finish the tag being typed as the picked name, by typing the rest of it: the cursor stays where typing leaves it. */
	private take(name: string): void {
		if (this.asking === "dm") return this.input.setText(""), void this.writeTo(name);
		const typed = /@([a-z0-9_-]*)$/i.exec(this.input.getExpandedText())?.[1] ?? "";
		this.input.insertTextAtCursor(`${name.slice(typed.length)} `);
		this.offer = 0;
	}

	render(width: number): string[] {
		this.columns.clear();
		this.bodyRows = [];
		this.usedBodies.clear();
		const lines = this.paintNotes(this.draw(width));
		// A long read can itself span 400 messages. Keep those layouts across keystrokes.
		if (this.bodies.size > 400) {
			for (const text of this.bodies.keys()) if (!this.usedBodies.has(text)) this.bodies.delete(text);
		}
		return lines.map(line => line.replaceAll(BODY_MARK, "").replaceAll(GLUED, "").replace(BODY_ROW, ""));
	}

	private readColumn(): Column | undefined {
		if (this.side === "channels" || this.asking) return undefined;
		return this.open() ? "thread" : "messages";
	}

	private paintNotes(screen: string[]): string[] {
		const { notes } = this;
		const column = this.readColumn();
		const laid = column && this.layout[column];
		const at = column && this.columns.get(column);
		if (!laid || !at || (!reader.active && !reader.jump && !notes.list.length)) return screen;
		const theme = this.theme as any;
		const editing = noteBox()?.editing(notes);
		const frame = { rows: laid.plain, rect: { x: at.x, y: 2, width: at.width, height: laid.room }, top: laid.first, theme };
		let out = notes.highlight(screen, frame);
		if (reader.active && !editing) out = reader.paint(out, laid.plain, { rect: frame.rect }, laid.first, theme, (this.tui as any).getShowHardwareCursor?.() === true);
		const hover = reader.active && reader.cursor && !editing ? notes.at(reader.cursor) : undefined;
		return reader.paintJump(notes.decorate(out, frame, hover, editing), frame);
	}

	private readKey(command: string, count: number): boolean {
		const column = this.readColumn();
		if (column) this.layout[column]?.expand?.();
		const laid = column && this.layout[column];
		if (!column || !laid) return false;
		if (command === "v" || command === "V") {
			reader.visual(laid.plain);
			return true;
		}
		if (command === "c") {
			const note = this.notes.open(laid.plain);
			if (note) noteBox()?.open(this.notes, note);
			return true;
		}
		if (command === "y") {
			this.copy(reader.text(laid.plain, line => this.boxes.at(line)));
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

	private draw(width: number): string[] {
		const { theme } = this;
		this.input.shape?.();
		const now = Date.now();
		const height = Math.max(10, this.tui.terminal.rows);
		const place = this.place;
		const thread = this.open();
		const rule = theme.fg("borderMuted", " │ ");
		const left = Math.max(16, Math.min(32, Math.floor(width * 0.2)));

		// Reserve the badge's width first: long names and titles must not push it off the sidebar.
		const counted = (label: string, count: number, suffix = "") => {
			const tail = (count ? theme.fg("accent", `${left < 20 ? " " : "  "}● ${count}`) : "") + suffix;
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
			} else {
				const { waiting, unread } = this.channel(row.channel);
				const suffix = (waiting ? theme.fg("warning", `  ⚑ ${waiting}`) : "") + (this.drafts.has(`#${row.channel}`) ? theme.fg("dim", "  ✎") : "");
				line = counted(`  ${theme.fg("dim", "#")} ${row.channel}`, unread, suffix);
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
		const overThread = (from: number, to: number, owners: number[], lines: string[]) => ({ from, to, lines, pick: (row: number) => this.pickReply(owners[row] ?? -1), move: (by: number) => this.shift.thread += by });
		this.regions = [{ from: 0, to: left, pick: (row) => void (row >= 0 && row < room && this.pickPlace(first + row, true)), move: (by) => this.movePlace(by) }];

		// The names offered for a tag stand above the box that is being written in.
		const offers = this.offers();
		this.offer = Math.max(0, Math.min(this.offer, offers.length - 1));
		const offered = offers.length ? [`  ${offers.map((name, i) => (i === this.offer ? theme.bold(theme.fg("accent", `@${name}`)) : theme.fg("dim", `@${name}`))).join("  ")}`] : [];
		const failed = this.note ? [`  ${theme.fg("error", this.note.split("\n")[0] ?? "")}`] : [];
		this.chipRow = -1;
		const draftFoot = (typing: string[], label: string, width: number) => {
			const before = [...typing, ...failed];
			const chips = this.readColumn() && this.notes.pending.length ? [this.notes.chipLine(theme as any, width)] : [];
			const foot = [...before, ...chips, ...offered, ...this.box(label, width, this.side !== "channels")];
			if (chips.length) this.chipRow = Math.max(2, height - foot.length) + before.length;
			return foot;
		};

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
			const foot = draftFoot(this.typing(this.chat.typingAt({ on: thread.id }, now)), thread.dm ? "Message" : "Message thread", rest);
			const said = this.threadLines(thread, rest, Math.max(1, height - 2 - foot.length), now);
			const middle = this.lit(this.column(head, said, foot, rest, height), left + 3, rest);
			this.columns.set("thread", { x: left + 3, width: rest });
			this.regions.push(overThread(left + 3, width, this.owners, said));
			return sidebar.map((line, i) => `${line}${rule}${middle[i]}`);
		}
		const mid = beside ? Math.floor((rest - 3) * 0.56) : rest;
		const typing = this.typing(this.chat.typingAt({ channel }, now));
		const middleFoot = beside ? [...typing, ...this.box(`Message #${channel}`, mid, false, false)] : draftFoot(typing, `Message #${channel}`, mid);
		const stream = this.streamLines(mid, Math.max(1, height - 2 - middleFoot.length), now);
		const inIt = this.chat.members(channel).filter((name) => name !== "you").map((name) => inked(theme, this.colorOf(name), name)).join("  ");
		const middle = this.lit(this.column(`${theme.bold(`# ${channel}`)}${inIt ? `   ${inIt}` : ""}`, stream, middleFoot, mid, height), left + 3, mid);
		const messages = this.owners;
		this.columns.set("messages", { x: left + 3, width: mid });
		this.regions.push({ from: left + 3, to: left + 3 + mid, lines: stream, pick: (row, twice) => this.pickMessage(messages[row] ?? -1, twice), move: (by) => this.shift.messages += by });
		if (!beside || !thread) return sidebar.map((line, i) => `${line}${rule}${middle[i]}`);
		const right = rest - 3 - mid;
		const foot = draftFoot(this.typing(this.chat.typingAt({ on: thread.id }, now)), "Message thread", right);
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
		if (into) this.enter();
	}

	/** Start making a channel or a direct message: the box asks for what it needs. */
	private ask(what: "channel" | "dm"): void {
		this.asking = what;
		this.side = "channels";
		this.sync();
		this.input.setText("");
		this.input.startWriting?.();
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
		const [name = "", ...members] = this.input.getExpandedText().trim().toLowerCase().split(/\s+/).map((word) => word.replace(/^[#@]/, ""));
		this.input.setText("");
		this.asking = undefined;
		if (!name) return;
		this.run(() => this.actions.channel(name, members));
		const at = this.channelIndex(name);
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
		reader.stop();
		this.message = this.step(this.message, by, this.stream().length);
		this.reply = -1;
		this.shift = { messages: 0, thread: 0 };
	}

	/** Pick a message of the open channel; picked already, or clicked twice, open its thread. */
	private pickMessage(index: number, twice = false): void {
		const thread = this.stream()[index];
		if (!thread) return;
		reader.stop();
		const again = twice || (this.side === "messages" && this.message === index);
		this.message = index;
		this.side = again ? "thread" : "messages";
		this.reply = -1;
		this.shift = { messages: 0, thread: 0 };
	}

	private moveReply(by: number): void {
		reader.stop();
		const thread = this.open();
		if (!thread) return;
		this.reply = this.step(this.reply, by, thread.replies.length + 1);
		this.shift.thread = 0;
	}

	private pickReply(index: number): void {
		if (index < 0 || !this.open()) return;
		reader.stop();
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
		if ((this.marked || this.copied) && (event.type === "wheel" || event.type === "press" || event.type === "click")) {
			this.marked = undefined;
			this.copied = false;
			this.tui.requestRender();
		}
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
		if (event.type === "wheel") region.move(region.lines ? event.wheelDelta ?? 0 : Math.sign(event.wheelDelta ?? 0));
		else if (event.type === "click" && event.button === "left") {
			const column = this.readColumn();
			if (column && event.y === this.chipRow && region.from === this.columns.get(column)?.x) {
				const note = this.notes.chipAt(event.x - region.from);
				const laid = this.layout[column];
				if (note) {
					if (laid) this.shift[column] += this.notes.revealBy(note, laid.first, laid.room);
					noteBox()?.open(this.notes, note);
				}
				return { handled: true, render: true };
			}
			const line = region.lines?.[event.y - 2] ?? "";
			const code = this.boxes.at(line);
			if (code !== undefined) this.copy(code);
			else {
				const [match] = line.matchAll(BODY_ROW);
				const hit = match && this.bodyRows[Number(match[1])];
				if (hit && this.side !== "channels") {
					const result = hit.body.handleMouse({ ...event, x: event.x - region.from - hit.indent, y: hit.y, width: hit.width, height: hit.height });
					if (result?.handled) return result;
				}
				region.pick(event.y - 2, (event.clickCount ?? 1) > 1);
			}
		}
		else return undefined;
		if (reader.jump && this.readColumn() !== this.readingIn) reader.stop();
		this.sync();
		this.tui.requestRender();
		return { handled: true };
	}

	// ── keys ────────────────────────────────────────────────────────────────

	/** Do something to the chat. It shows in the chat itself; only what could not be done is said. */
	private async run(action: () => string | Promise<string>, sent?: () => void): Promise<void> {
		try {
			const result = action();
			if (result instanceof Promise) await result;
			sent?.();
		} catch (error) {
			this.note = error instanceof Error ? error.message : String(error);
		}
		this.refresh();
	}

	/** A channel opens its messages. A DM opens the thread directly. */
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
		const typed = this.input.getExpandedText().trim();
		const place = this.place;
		const { notes } = this;
		const ready = "draft" in place ? [] : notes.ready;
		if ((!typed && !ready.length) || "fold" in place) return;
		const thread = this.open();
		this.input.setText("");
		// The first message of a direct message makes the conversation.
		if ("draft" in place) {
			this.run(() => this.actions.dm(place.draft, typed), () => notes.markSent([]));
			return this.writeTo(place.draft);
		}
		const text = ready.length ? notes.compose(typed, ready) : typed;
		this.run(() => this.actions.say(text, thread?.id, thread || !("channel" in place) ? undefined : place.channel), () => notes.markSent(ready));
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
		if (reader.jump) return this.input.handleInput(data);
		if (VOCAB && this.actions.vocab && matchesKey(data, VOCAB)) return this.actions.vocab();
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
				this.input.setText("");
			} else if (offered.length && (matchesKey(data, "tab") || this.keys.matches(data, "tui.select.up") || this.keys.matches(data, "tui.select.down"))) {
				if (matchesKey(data, "tab")) this.take(offered[this.offer] ?? offered[0]!);
				else this.offer = (this.offer + (this.keys.matches(data, "tui.select.up") ? -1 : 1) + offered.length) % offered.length;
			} else if (confirm && this.asking === "dm") {
				const typedName = this.input.getExpandedText().trim().replace(/^@/, "").toLowerCase();
				this.input.setText("");
				this.writeTo(offered[this.offer] ?? typedName);
			} else if (confirm) this.makeChannel();
			else this.input.handleInput(data);
			this.tui.requestRender();
			return;
		}
		// Among the channels nothing is being written, whatever was left in the box.
		const typed = this.side === "channels" ? "" : this.input.getExpandedText().trim();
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
		if (this.side !== "channels") {
			if (matchesKey(data, "shift+enter") || matchesKey(data, "alt+enter")) return this.input.insertTextAtCursor("\n");
			const paste = draftPaste(data);
			if (paste !== undefined) return this.input.insertTextAtCursor(paste);
		}
		const thread = this.open();
		const state = thread?.task ? this.chat.state(thread, Date.now()) : undefined;
		const up = this.keys.matches(data, "tui.select.up");
		const down = this.keys.matches(data, "tui.select.down");
		const into = matchesKey(data, "ctrl+enter") || matchesKey(data, "ctrl+l") || matchesKey(data, "tab");
		if (cancel || matchesKey(data, "ctrl+h")) {
			// Out: from a thread to its channel's messages, from there (or a direct message) to the channels.
			if (this.side !== "channels") this.side = this.side === "thread" && "channel" in place ? "messages" : "channels";
			// A draft that was left without a first message is dropped.
			if (this.side === "channels" && this.draft && !this.input.getExpandedText().trim()) {
				this.draft = undefined;
				this.refresh();
			}
		} else if (thread && state === "blocked" && confirm && !into && /^\/pick [1-9]\d*$/.test(typed)) {
			const option = thread.options[Number(typed.slice(6)) - 1];
			if (option) {
				this.input.setText("");
				this.run(() => this.actions.unblock(thread.id, option));
			}
		} else if (confirm && (typed || (this.side !== "channels" && this.notes.ready.length)) && !into) {
			this.send();
		} else if (thread && state === "blocked" && confirm && !thread.options.length) {
			this.run(() => this.actions.unblock(thread.id));
		} else if (confirm || into) {
			// In: a channel's messages, then the picked message's thread.
			if (this.side === "channels") this.enter();
			else if (this.side === "messages") this.pickMessage(this.message, true);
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
		} else if (thread && state === "blocked" && !typed && !this.notes.pending.length && /^[1-9]$/.test(data) && thread.options[Number(data) - 1]) {
			this.run(() => this.actions.unblock(thread.id, thread.options[Number(data) - 1]));
		} else if (this.side !== "channels") {
			// Among the channels there is nothing to write in: going into one comes first.
			this.input.handleInput(data);
		}
		this.tui.requestRender();
	}
}
