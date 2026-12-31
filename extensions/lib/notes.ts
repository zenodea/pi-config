import { isDeepStrictEqual } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, type Color, colorToHex, compositeTuiLine, foregroundAnsi, indexedColor, mixColors, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { CODE_MARK, paintColumns, type Passage, type Pos, quote, type Reader, type Span } from "./reader.ts";

export interface Note {
	n: number;
	quote: string;
	passages: Passage[];
	readonly spans: Span[];
	text: string;
	sent: boolean;
	draft: boolean;
}

export interface ReadTarget {
	readonly active: boolean;
	readonly jumping: boolean;
	read(command: string, count: number): boolean;
	jumpKey(data: string): boolean;
	cancelSelection(): boolean;
	stop(): void;
}

export interface NoteBox {
	open(owner: Notes, note: Note): void;
	editing(owner: Notes): Editing | undefined;
}

export const NOTE_BOX = Symbol.for("dotfiles.pi.note-box");
export const MAX_NOTE_WIDTH = 64;

export interface Frame {
	rows: string[];
	rect: { x: number; y: number; width: number; height: number };
	top: number;
	theme: Theme;
	scrollbar?: boolean;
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
	const chars = Array.from(text);
	return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : text;
}

export class Notes {
	list: Note[] = [];
	private next = 1;
	private where = new Map<Note, Span[] | undefined>();
	private chips: { start: number; end: number; note: Note }[] = [];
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

	open(rows: string[]): Note | undefined {
		const passages = this.reader.selection(rows);
		if (!passages.length || !this.reader.cursor) return;
		const existing = this.at(this.reader.cursor, true);
		if (existing && (passages.length === 1 || isDeepStrictEqual(existing.passages, passages))) return existing;
		const note = {
			n: this.next++, quote: quote(passages), passages, text: "", sent: false, draft: true,
			get spans() { return passages.flatMap(p => p.spans); },
		};
		this.list.push(note);
		this.where.set(note, note.spans);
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
		this.where.delete(note);
		if (note.sent) return;
		for (const other of this.list) if (!other.sent && other.n > note.n) other.n--;
		this.next--;
	}

	clear(): void {
		this.list = [];
		this.next = 1;
		this.where.clear();
		this.chips = [];
	}

	compose(typed: string, only = this.ready): string {
		const parts = only.map((note) => `[${note.n}] "${clip(note.quote, QUOTE_LIMIT)}"\n${note.text.replace(/\n\s*\n/g, "\n")}`);
		return [HEADER, ...parts, typed].filter(Boolean).join("\n\n");
	}

	markSent(only = this.ready): void {
		for (const note of this.list) if (note.sent) this.drop(note);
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
		for (const passage of note.passages) {
			const found = this.reader.locate(rows, passage);
			if (!found) return;
			passage.spans = found;
		}
		return note.spans;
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
		const chipWidth = rect.width - (frame.scrollbar ? 1 : 0);
		const margins = new Map<number, { left: number; right: number }>();
		for (const { note, last } of chips) {
			const y = rect.y + last.row - top;
			const label = chip(theme, note);
			const row = frame.rows[last.row]!;
			if (!row.includes(CODE_MARK)) {
				const cell = this.reader.unitAt(frame.rows, { row: last.row, col: last.start })?.box;
				const right = Math.min(chipWidth, cell?.right ?? chipWidth);
				const digits = label.replace(/ (\d+) /, "$1");
				const line = out[y]!;
				out[y] = insert(line, rect.x + last.end, rect.x + right, label, digits);
				if (!cell || out[y] !== line) continue;
				// Right-aligned cells may only have room before the text.
				const left = last.start - visibleWidth(digits);
				if (left > cell.left && last.start <= chipWidth) {
					out[y] = insert(line, rect.x + left, rect.x + last.start, label, digits);
					if (out[y] !== line) continue;
				}
			}
			// Use the margin for code and cells with no room for the complete number.
			let edges = margins.get(y);
			if (!edges) {
				const plain = stripTerminalSequences(row);
				edges = { left: plain.length - plain.trimStart().length, right: visibleWidth(plain.trimEnd()) };
				margins.set(y, edges);
			}
			const size = visibleWidth(label);
			let x: number;
			if (edges.right + size <= chipWidth) {
				x = edges.right;
				edges.right += size;
			} else if (edges.left >= size) x = edges.left -= size;
			else continue;
			out[y] = compositeTuiLine(out[y]!, label, rect.x + x, size, Math.max(visibleWidth(out[y]!), rect.x + x + size));
		}

		const composite = (y: number, x: number, width: number, lines: string[]) => {
			lines.forEach((line, i) => {
				const at = y + i;
				if (at < rect.y || at >= rect.y + rect.height || out[at] === undefined) return;
				out[at] = compositeTuiLine(out[at]!, line, x, width, Math.max(visibleWidth(out[at]!), x + width));
			});
		};

		const maxWidth = Math.min(MAX_NOTE_WIDTH, rect.width >= 15 ? rect.width - 4 : Math.max(1, rect.width));
		const near = (spans: Span[], height: number, width: number): Place => {
			const first = spans[0]!, last = spans[spans.length - 1]!;
			const below = rect.y + last.row - top + 1, above = rect.y + first.row - top - height;
			const bottom = rect.y + rect.height;
			const useAbove = below + height > bottom && above >= rect.y;
			const row = Math.max(rect.y, Math.min(useAbove ? above : below, bottom - height));
			const indent = Math.max(2, (useAbove ? first : last).start);
			const col = rect.x + Math.max(0, Math.min(indent, rect.width - width - 1));
			return { row, col, width };
		};

		const hovered = hover && located.find((x) => x.note === hover);
		if (hovered && hovered.note !== editing?.note && rect.width >= 10 && rect.height > 0) {
			const above = hovered.spans[0]!.row - top, below = top + rect.height - hovered.spans.at(-1)!.row - 1;
			const room = Math.min(rect.height, Math.max(0, above, below) || rect.height);
			const lines = this.box(theme, hovered.note, maxWidth, room);
			const { row, col, width } = near(hovered.spans, lines.length, visibleWidth(lines[0]!));
			composite(row, col, width, lines);
		}

		const edited = editing && located.find((x) => x.note === editing.note);
		if (editing && edited) editing.place(near(edited.spans, editing.height, maxWidth));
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
		this.chips = [];
		let line = "", start = 1;
		for (const note of this.pending) {
			const label = chip(theme, note);
			const end = start + visibleWidth(label);
			if (end > width) return line + (start <= width ? theme.fg("dim", "…") : "");
			line += " " + label;
			this.chips.push({ start, end, note });
			start = end + 1;
		}
		return line;
	}

	chipAt(x: number): Note | undefined {
		const note = this.chips.find(hit => x >= hit.start && x < hit.end)?.note;
		return note && !note.sent && this.list.includes(note) ? note : undefined;
	}

	// How far to scroll to show the start of the passage, if it is offscreen.
	revealBy(note: Note, top: number, height: number): number {
		const row = this.where.get(note)?.[0]?.row;
		if (row === undefined || (row >= top && row < top + height)) return 0;
		return Math.max(0, row - Math.floor(height / 2)) - top;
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
