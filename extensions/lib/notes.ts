import type { Theme } from "@earendil-works/pi-coding-agent";
import { compositeTuiLine, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { paintColumns, type Pos, type Reader, type Span, spanText } from "./reader.ts";

export interface Note {
	n: number;
	quote: string;
	spans: Span[];
	text: string;
	sent: boolean;
	draft: boolean;
}

export interface ReadTarget {
	readonly active: boolean;
	read(command: string, count: number): boolean;
	comment(): void;
	stop(): void;
}

export interface NoteBox {
	open(owner: Notes, note: Note): void;
	editing(owner: Notes): Editing | undefined;
}

export const NOTE_BOX = Symbol.for("dotfiles.pi.note-box");

export interface Frame {
	rows: string[];
	rect: { x: number; y: number; width: number; height: number };
	top: number;
	theme: Theme;
}

export interface Place {
	row: number;
	col: number;
	width: number;
}

export interface Editing {
	note: Note;
	height: number;
	place: (place: Place) => void;
}

const COLORS = ["warning", "accent", "syntaxFunction", "syntaxKeyword", "success", "error"] as const;
const QUOTE_LIMIT = 600;
const BOX_MAX = 64;
const HEADER = "Notes on what you wrote:";
const SGR = /\x1b\[[0-9;:]*m/g;
const RESET = "\x1b[0m";

type Rgb = number[];

function rgb(read: () => string): Rgb | undefined {
	try {
		return /\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(read())?.slice(1).map(Number);
	} catch {
		return undefined;
	}
}

const fgCode = (c: Rgb) => `\x1b[38;2;${c.join(";")}m`;
const bgCode = (c: Rgb) => `\x1b[48;2;${c.join(";")}m`;
const mix = (a: Rgb, b: Rgb, amount: number) => a.map((v, i) => Math.round(v + (b[i]! - v) * amount));

type Numbered = Pick<Note, "n" | "sent">;

export function colorOf(note: Numbered): (typeof COLORS)[number] {
	return COLORS[(note.n - 1) % COLORS.length]!;
}

function tones(theme: Theme, note: Numbered): { color?: Rgb; page?: Rgb } {
	return { color: rgb(() => theme.getFgAnsi(colorOf(note))), page: rgb(() => theme.getBgAnsi("customMessageBg")) };
}

export function chip(theme: Theme, note: Numbered): string {
	const { color, page } = tones(theme, note);
	const label = ` ${note.n} `;
	if (!color || !page) return `\x1b[7m${label}\x1b[27m`;
	return note.sent ? `${bgCode(mix(page, color, 0.3))}${fgCode(color)}${label}${RESET}` : `\x1b[1m${bgCode(color)}${fgCode(page)}${label}${RESET}`;
}

function mark(theme: Theme, note: Note): string {
	const { color, page } = tones(theme, note);
	if (!color || !page) return "\x1b[4m";
	return bgCode(mix(page, color, note.sent ? 0.12 : 0.3));
}

function styleOf(text: string): string {
	const codes = text.match(SGR) ?? [];
	let from = 0;
	codes.forEach((code, i) => {
		if (code === RESET || code === "\x1b[m") from = i + 1;
	});
	return codes.slice(from).join("");
}

function insert(line: string, x: number, right: number, label: string, compact: string): string {
	const head = sliceByColumn(line, 0, x, true);
	const mid = sliceByColumn(line, x, Math.max(0, right - x), true);
	const tail = sliceByColumn(line, right, Math.max(0, visibleWidth(line) - right), true);
	const plain = stripTerminalSequences(mid);
	const free = right - x - visibleWidth(plain.trimEnd());
	const restore = RESET + styleOf(head);
	const width = visibleWidth(label);
	if (free >= width) return head + label + restore + sliceByColumn(mid, 0, right - x - width, true) + tail;
	const small = visibleWidth(compact);
	if (plain.slice(0, small).trim() || x + small > right) return line;
	return head + compact + restore + sliceByColumn(mid, small, right - x - small, true) + tail;
}

function clip(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export class Notes {
	list: Note[] = [];
	private next = 1;
	private where = new Map<Note, Span[] | undefined>();
	private reader: Reader;

	constructor(reader: Reader) {
		this.reader = reader;
	}

	get pending(): Note[] {
		return this.list.filter((note) => !note.sent);
	}

	get ready(): Note[] {
		return this.pending.filter((note) => !note.draft && note.text);
	}

	open(quote: string, spans: Span[]): Note {
		const note = { n: this.next++, quote, spans, text: "", sent: false, draft: true };
		this.list.push(note);
		return note;
	}

	save(note: Note, text: string): void {
		if (!text) return this.drop(note);
		note.text = text;
		note.draft = false;
	}

	drop(note: Note): void {
		if (!this.list.includes(note)) return;
		this.list = this.list.filter((other) => other !== note);
		if (note.sent) return;
		for (const other of this.list) if (!other.sent && other.n > note.n) other.n--;
		this.next--;
	}

	clear(): void {
		this.list = [];
		this.next = 1;
		this.where.clear();
	}

	compose(typed: string, only = this.ready): string {
		const parts = only.map((note) => `[${note.n}] "${clip(note.quote, QUOTE_LIMIT)}"\n${note.text.replace(/\n\s*\n/g, "\n")}`);
		return [HEADER, ...parts, typed].filter(Boolean).join("\n\n");
	}

	markSent(only = this.ready): void {
		for (const note of only) note.sent = true;
		this.pending.forEach((note, i) => (note.n = i + 1));
		this.next = this.pending.length + 1;
	}

	at(pos: Pos, pendingOnly = false): Note | undefined {
		return [...this.list]
			.reverse()
			.find((note) => (!pendingOnly || !note.sent) && (this.where.get(note) ?? []).some((s) => s.row === pos.row && pos.col >= s.start && pos.col < s.end));
	}

	private find(note: Note, rows: string[]): Span[] | undefined {
		const plain = (row: number) => (rows[row] === undefined ? undefined : stripTerminalSequences(rows[row]!));
		if (note.spans.length && spanText(plain, note.spans) === note.quote) return note.spans;
		const found = this.reader.locate(rows, note.quote, note.spans[0]?.row ?? 0);
		if (found) note.spans = found;
		return found;
	}

	highlight(screen: string[], frame: Frame): string[] {
		const { rect, top, theme } = frame;
		const out = [...screen];
		this.where.clear();
		for (const note of this.list) {
			const spans = this.find(note, frame.rows);
			this.where.set(note, spans);
			const open = mark(theme, note);
			for (const span of spans ?? []) {
				const y = rect.y + span.row - top;
				if (y < rect.y || y >= rect.y + rect.height || out[y] === undefined) continue;
				out[y] = paintColumns(out[y]!, rect.x + span.start, rect.x + span.end, open);
			}
		}
		return out;
	}

	decorate(screen: string[], frame: Frame, hover?: Note, editing?: Editing): string[] {
		const { rect, top, theme } = frame;
		const out = [...screen];
		const right = rect.x + rect.width;
		const onScreen = (row: number) => row >= top && row < top + rect.height;
		const located = this.list.map((note) => ({ note, spans: this.where.get(note) })).filter((x): x is { note: Note; spans: Span[] } => !!x.spans?.length);

		const chips = located
			.map(({ note, spans }) => ({ note, last: spans[spans.length - 1]! }))
			.filter(({ note, last }) => !note.sent && onScreen(last.row))
			.sort((a, b) => b.last.end - a.last.end);
		for (const { note, last } of chips) {
			const y = rect.y + last.row - top;
			const label = chip(theme, note);
			out[y] = insert(out[y]!, rect.x + last.end, right, label, label.replace(/ (\d+) /, "$1"));
		}

		const composite = (y: number, x: number, width: number, lines: string[]) => {
			lines.forEach((line, i) => {
				const at = y + i;
				if (at < rect.y || at >= rect.y + rect.height || out[at] === undefined) return;
				out[at] = compositeTuiLine(out[at]!, line, x, width, Math.max(visibleWidth(out[at]!), x + width));
			});
		};

		const near = (spans: Span[], height: number) => {
			const below = rect.y + spans[spans.length - 1]!.row - top + 1;
			const above = rect.y + spans[0]!.row - top - height;
			const bottom = rect.y + rect.height;
			const row = below + height <= bottom ? below : above >= rect.y ? above : Math.max(rect.y, Math.min(below, bottom - height));
			return { row, indent: Math.max(2, Math.min(spans[0]!.start, rect.width)) };
		};

		const hovered = hover && located.find((x) => x.note === hover);
		if (hovered && hovered.note !== editing?.note) {
			const width = Math.min(BOX_MAX, rect.width - 4);
			const lines = this.box(theme, hovered.note, width);
			const { row, indent } = near(hovered.spans, lines.length);
			composite(row, rect.x + Math.min(indent, rect.width - width - 1), width, lines);
		}

		const edited = editing && located.find((x) => x.note === editing.note);
		if (editing && edited) {
			const width = Math.min(BOX_MAX, rect.width - 4);
			const { row, indent } = near(edited.spans, editing.height);
			editing.place({ row, col: rect.x + Math.min(indent, rect.width - width - 1), width });
		}
		return out;
	}

	private box(theme: Theme, note: Note, width: number): string[] {
		const number = note.sent ? "" : `${note.n}`;
		const inner = Math.max(4, width - number.length - 4);
		const text = note.sent ? theme.fg("muted", note.text) : note.text;
		const wrapped = wrapTextWithAnsi(text, inner);
		return wrapped.map((line, i) => {
			const lead = !number ? "" : i === 0 ? `${theme.bold(theme.fg(colorOf(note), number))} ` : `${" ".repeat(number.length)} `;
			const body = `${theme.fg(colorOf(note), "▌")} ${lead}${line}`;
			const pad = Math.max(0, width - visibleWidth(body));
			return theme.bg("selectedBg", `${body}${" ".repeat(pad)}`);
		});
	}

	chipLine(theme: Theme, width: number): string {
		return truncateToWidth(` ${this.pending.map((note) => chip(theme, note)).join(" ")}`, width, "…");
	}
}

export interface SentNote {
	n: number;
	quote: string;
	text: string;
}

export function parseSent(text: string): { notes: SentNote[]; rest: string } | undefined {
	if (!text.startsWith(`${HEADER}\n\n`)) return undefined;
	const blocks = text.slice(HEADER.length + 2).split("\n\n");
	const notes: SentNote[] = [];
	for (const block of blocks) {
		const found = /^\[(\d+)\] "(.*)"\n([\s\S]+)$/.exec(block);
		if (!found) break;
		notes.push({ n: Number(found[1]), quote: found[2]!, text: found[3]! });
	}
	return notes.length ? { notes, rest: blocks.slice(notes.length).join("\n\n") } : undefined;
}

export function sentLines(theme: Theme, notes: SentNote[], width: number, bar: string): string[] {
	const lines: string[] = [];
	notes.forEach((note, i) => {
		const label = chip(theme, { n: note.n, sent: false });
		const indent = " ".repeat(visibleWidth(label) + 1);
		const room = Math.max(8, width - visibleWidth(bar) - indent.length);
		if (i > 0) lines.push(bar.trimEnd());
		lines.push(`${bar}${label} ${theme.fg("dim", `\x1b[3m${truncateToWidth(`“${note.quote}”`, room, "…")}\x1b[23m`)}`);
		for (const line of wrapTextWithAnsi(note.text, room)) lines.push(`${bar}${indent}\x1b[1m${line}\x1b[22m`);
	});
	return lines;
}
