import type { Theme } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, type Color, colorToHex, compositeTuiLine, foregroundAnsi, indexedColor, mixColors, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { paintColumns, type Pos, type Reader, type Span } from "./reader.ts";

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

const COLORS = ["warning", "syntaxFunction", "syntaxKeyword", "success", "error"] as const;
const QUOTE_LIMIT = 600;
const BOX_MAX = 64;
const HEADER = "Notes on what you wrote:";
const SGR = /\x1b\[[0-9;:]*m/g;
const RESET = "\x1b[0m";

type Numbered = Pick<Note, "n" | "sent">;
type Palette = Partial<Pick<Theme, "colors" | "getColorMode">>;

// Compare both RGB and terminal output: two distinct theme colors can become the same 256-color cell.
function differs(theme: Palette, color: Color): boolean {
	const accent = theme.colors?.accent;
	const mode = theme.getColorMode?.() ?? "truecolor";
	return !accent || (colorToHex(color) !== colorToHex(accent) && foregroundAnsi(color, mode) !== foregroundAnsi(accent, mode));
}

export function noteColor(theme: Palette, n: number): Color {
	const palette = theme.colors;
	const choices = palette ? COLORS.map(key => palette[key]).filter(color => differs(theme, color)) : [];
	if (!choices.length) choices.push(...[indexedColor(39), indexedColor(220)].filter(color => differs(theme, color)));
	return choices[Math.max(0, n - 1) % choices.length]!;
}

export function noteInk(theme: Palette, n: number, text: string): string {
	return theme.colors ? foregroundAnsi(noteColor(theme, n), theme.getColorMode?.() ?? "truecolor") + text + "\x1b[39m" : text;
}

function tint(theme: Theme, color: Color, amount: number): string {
	const mixed = mixColors(theme.colors.customMessageBg, color, amount, "srgb");
	return backgroundAnsi(differs(theme, mixed) ? mixed : color, theme.getColorMode());
}

export function chip(theme: Theme, note: Numbered): string {
	const label = ` ${note.n} `;
	if (!theme.colors) return `\x1b[7m${label}\x1b[27m`;
	const color = noteColor(theme, note.n);
	const mode = theme.getColorMode();
	return note.sent ? `${tint(theme, color, 0.3)}${foregroundAnsi(color, mode)}${label}${RESET}` : `\x1b[1m${backgroundAnsi(color, mode)}${foregroundAnsi(theme.colors.customMessageBg, mode)}${label}${RESET}`;
}

function mark(theme: Theme, note: Note): string {
	return theme.colors ? tint(theme, noteColor(theme, note.n), note.sent ? 0.12 : 0.3) : "\x1b[4m";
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
		this.renumberPending();
	}

	reopen(only: Note[]): void {
		for (const note of only) note.sent = false;
		this.renumberPending();
	}

	private renumberPending(): void {
		this.pending.forEach((note, i) => (note.n = i + 1));
		this.next = this.pending.length + 1;
	}

	at(pos: Pos, pendingOnly = false): Note | undefined {
		return [...this.list]
			.reverse()
			.find((note) => (!pendingOnly || !note.sent) && (this.where.get(note) ?? []).some((s) => s.row === pos.row && pos.col >= s.start && pos.col < s.end));
	}

	private find(note: Note, rows: string[]): Span[] | undefined {
		if (this.reader.matches(rows, note.spans, note.quote)) return note.spans;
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
		const onScreen = (row: number) => row >= top && row < top + rect.height;
		const located = this.list.map((note) => ({ note, spans: this.where.get(note) })).filter((x): x is { note: Note; spans: Span[] } => !!x.spans?.length);

		const chips = located
			.map(({ note, spans }) => ({ note, last: spans[spans.length - 1]! }))
			.filter(({ note, last }) => !note.sent && onScreen(last.row))
			.sort((a, b) => b.last.end - a.last.end);
		for (const { note, last } of chips) {
			const y = rect.y + last.row - top;
			const cell = this.reader.unitAt(frame.rows, { row: last.row, col: last.start })?.box;
			const right = rect.x + Math.min(rect.width, cell?.right ?? rect.width);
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
			const first = spans[0]!, last = spans[spans.length - 1]!;
			const below = rect.y + last.row - top + 1, above = rect.y + first.row - top - height;
			const bottom = rect.y + rect.height;
			const useAbove = below + height > bottom && above >= rect.y;
			const row = Math.max(rect.y, Math.min(useAbove ? above : below, bottom - height));
			return { row, indent: Math.max(2, (useAbove ? first : last).start) };
		};

		const hovered = hover && located.find((x) => x.note === hover);
		if (hovered && hovered.note !== editing?.note && rect.width >= 10 && rect.height > 0) {
			const above = hovered.spans[0]!.row - top, below = top + rect.height - hovered.spans.at(-1)!.row - 1;
			const room = Math.min(rect.height, Math.max(0, above, below) || rect.height);
			const lines = this.box(theme, hovered.note, Math.min(BOX_MAX, rect.width - 4), room);
			const width = visibleWidth(lines[0]!);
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

	private box(theme: Theme, note: Note, maxWidth: number, maxRows: number): string[] {
		const number = note.sent ? "" : `${note.n}`;
		const inner = Math.max(1, maxWidth - 3 - (number ? number.length + 1 : 0));
		const text = note.sent ? theme.fg("muted", note.text) : note.text;
		const wrapped = wrapTextWithAnsi(text, inner);
		const rows = wrapped.slice(0, maxRows).map((line, i) => {
			const lead = !number ? "" : i === 0 ? `${theme.bold(noteInk(theme, note.n, number))} ` : `${" ".repeat(number.length)} `;
			if (i === maxRows - 1 && wrapped.length > maxRows) line = truncateToWidth(line, inner - 1, "") + "…";
			return `${noteInk(theme, note.n, "▌")} ${lead}${line}`;
		});
		const width = Math.min(maxWidth, 1 + Math.max(...rows.map(visibleWidth)));
		return rows.map(row => theme.bg("selectedBg", truncateToWidth(row, width, "", true)));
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
