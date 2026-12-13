/**
 * Reader - a reading cursor in the transcript, with the sentence under it lit up.
 *
 * Only rows marked by a user/assistant message body are read. Each is text, a table border,
 * a table row, code, or blank, and is cut into units:
 *   text   sentences, inside paragraphs (blank rows, list items and messages split them)
 *   table  just the current cell; borders are skipped
 *   code   one unit per line
 * Paragraphs are text paragraphs, table rows and code blocks; messages start at
 * pi's OSC 133 prompt marks.
 *
 * modal-editor.ts drives it: hjkl move, [ ] sentences, { } paragraphs, ( ) messages.
 * Braces highlight the whole paragraph; other motions highlight just the current unit.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

export interface Pos {
	row: number;
	col: number;
}
export interface Span {
	row: number;
	start: number;
	end: number;
}
interface Box {
	top: number;
	bottom: number;
	left: number;
	right: number;
}
interface Unit {
	start: Pos;
	spans: Span[];
	box?: Box;
	para: number;
}
interface Model {
	rows: string[];
	length: number;
	plain: string[];
	units: Unit[];
	byRow: Map<number, Unit[]>;
	paragraphs: Pos[];
	messages: Pos[];
	byPara: Map<number, Unit[]>;
	texts?: Map<string, Span[][]>;
}

const MESSAGE_MARK = "\x1b]133;A";
/** Zero-width provenance from the message renderer, never inferred from the visible text. */
export const BODY_MARK = "\x1b_pi:body\x07";
export const SKIP_MARK = "\x1b_pi:skip\x07";
export const CODE_MARK = "\x1b_chat:code:";
const FOCUSED_CURSOR = /\x1b_pi:c\x07(?:\x1b_pi:fc\x07(.*?)(?:\x1b_pi:\/fc\x07|$))?/gs;
const BULLET = /^([-*•+]|\d+[.)])\s/;
const ABBREVIATIONS = new Set(["e.g", "i.e", "vs", "etc", "mr", "mrs", "ms", "dr", "st", "no", "approx", "incl", "cf"]);
// Only styling can reset the highlight. Leave hyperlinks and Pi's paired cursor markers intact.
const SGR = /\x1b\[[0-9;:]*m/g;
// Left bars pi and the visual extensions draw: your messages ▌, thinking ▏.
const BARS = /^[▌▏▎▍]$/;
const BARS_ALL = /[▌▏▎▍]/g;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const before = (a: Pos, b: Pos) => a.row < b.row || (a.row === b.row && a.col < b.col);

// A row as plain characters with their columns; message bars (yours ▌, thinking ▏) read as spaces.
function chars(plain: string): { ch: string; col: number }[] {
	const out: { ch: string; col: number }[] = [];
	let col = 0;
	for (const { segment: ch } of graphemes.segment(plain)) {
		out.push({ ch: BARS.test(ch) ? " " : ch, col });
		col += visibleWidth(ch);
	}
	return out;
}

export function spanText(plain: (row: number) => string | undefined, spans: Span[]): string {
	return spans.map((s) => sliceByColumn((plain(s.row) ?? "").replace(BARS_ALL, " "), s.start, s.end - s.start)).join(" ");
}

// [first, last+1) columns of the non-space text between two columns.
function extent(row: { ch: string; col: number }[], from = 0, to = Infinity): [number, number] | undefined {
	const inside = row.filter((c) => c.col >= from && c.col < to && c.ch.trim());
	const last = inside.at(-1);
	return last ? [inside[0]!.col, last.col + visibleWidth(last.ch)] : undefined;
}

// Sentence ends: . ! ? … followed (after closing quotes or brackets) by a space or the end.
export function sentenceBreaks(text: string): [number, number][] {
	const out: [number, number][] = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (!".!?…".includes(text[i]!)) continue;
		let end = i + 1;
		while (end < text.length && ".!?…\"')]”’".includes(text[end]!)) end++;
		if (end < text.length && text[end] !== " ") continue;
		const word = /([\w.]+)\.$/.exec(text.slice(start, i + 1))?.[1]?.toLowerCase() ?? "";
		if (text[i] === "." && (ABBREVIATIONS.has(word) || /^[a-z]$/i.test(word))) continue;
		out.push([start, end]);
		start = end + 1;
		i = end;
	}
	if (start < text.length) out.push([start, text.length]);
	return out.map(([s, e]) => [s + (text.slice(s, e).length - text.slice(s, e).trimStart().length), e] as [number, number]).filter(([s, e]) => e > s);
}

function build(rows: string[]): Model {
	const plain = rows.map(raw => {
		if (!raw.includes(BODY_MARK) || raw.includes(SKIP_MARK)) return "";
		const text = stripTerminalSequences(raw);
		if (!raw.includes(CODE_MARK)) return text;
		// Keep the columns of the code for selection, not the decorative sides or a surrounding list indent.
		const cell = /^(.*?)┆ (.*) ┆\s*$/.exec(text);
		return cell ? " ".repeat(visibleWidth(cell[1]!) + 2) + cell[2] : "";
	});
	const cells = plain.map(chars);
	const kind = rows.map((raw, r) => {
		const s = plain[r]!.replace(BARS_ALL, " ").trim();
		if (!raw.includes(BODY_MARK) || raw.includes(SKIP_MARK)) return "skip";
		if (raw.includes(CODE_MARK)) return "boxedCode";
		if (!s) return "blank";
		if (/^[┌├└]/.test(s) && /[─┬┼┴]/.test(s)) return "border";
		if (s.startsWith("│") && s.endsWith("│")) return "cell";
		// pi colours its own markdown fences; a ``` in plain text is just text.
		if (s.startsWith("```") && /\x1b\[[0-9;]*m```/.test(raw)) return "fence";
		return "text";
	});
	const units: Unit[] = [];
	const paragraphs: Pos[] = [];
	const messages: Pos[] = [];
	const isMessageStart = (r: number) => rows[r]!.startsWith(MESSAGE_MARK);

	// Inside a markdown code block. A new message or a non-body row ends it, so one
	// unclosed fence can never swallow the rest of the transcript.
	let inCode = false, newCode = false, newMessage = false;
	for (let r = 0; r < rows.length; ) {
		const firstUnit = units.length;
		if (kind[r] === "skip") inCode = false;
		if (isMessageStart(r)) {
			inCode = false;
			newMessage = true;
		}
		const k = kind[r];
		if (k === "boxedCode") {
			do {
				const range = extent(cells[r]!);
				if (range) {
					const start = { row: r, col: range[0] };
					if (firstUnit === units.length) paragraphs.push(start);
					units.push({ start, spans: [{ row: r, start: range[0], end: range[1] }], para: paragraphs.length - 1 });
				}
				r++;
			} while (kind[r] === "boxedCode" && !isMessageStart(r) && !rows[r]!.includes("╭┄"));
		} else if (k === "fence") {
			inCode = !inCode;
			newCode = inCode;
			r++;
		} else if (inCode || k === "blank" || k === "skip") {
			const span = k === "blank" || k === "skip" ? undefined : extent(cells[r]!);
			if (span) {
				const start = { row: r, col: span[0] };
				if (inCode && newCode) paragraphs.push(start);
				newCode = false;
				units.push({ start, spans: [{ row: r, start: span[0], end: span[1] }], para: inCode ? paragraphs.length - 1 : -1 });
			}
			r++;
		} else if (k === "border" || k === "cell") {
			r = buildTable(r, kind, cells, units, paragraphs);
		} else {
			r = buildParagraph(r, kind, cells, plain, units, paragraphs, isMessageStart);
		}
		if (newMessage && units[firstUnit]) {
			messages.push(units[firstUnit]!.start);
			newMessage = false;
		}
	}

	const byRow = new Map<number, Unit[]>();
	for (const unit of units) {
		for (const { row } of unit.spans) {
			byRow.set(row, [...(byRow.get(row) ?? []), unit]);
		}
	}
	const byPara = new Map<number, Unit[]>();
	for (const unit of units) if (unit.para >= 0) byPara.set(unit.para, [...(byPara.get(unit.para) ?? []), unit]);
	return { rows, length: rows.length, plain, units, byRow, byPara, paragraphs, messages };
}

function range(from: number, to: number): number[] {
	return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

// A text paragraph from row r: rows until a blank, a non-text row, a new message or a new list item.
function buildParagraph(r: number, kind: string[], cells: { ch: string; col: number }[][], plain: string[], units: Unit[], paragraphs: Pos[], isMessageStart: (r: number) => boolean): number {
	const segments: { row: number; col: number; offset: number; text: string }[] = [];
	let text = "";
	let row = r;
	do {
		const span = extent(cells[row]!);
		if (span) {
			let [from] = span;
			const line = cells[row]!.filter((c) => c.col >= from && c.col < span[1]);
			// Leave a list marker out of the sentence.
			const marker = row === r ? BULLET.exec(line.map((c) => c.ch).join(""))?.[0].length ?? 0 : 0;
			const kept = line.slice(marker);
			if (kept.length) {
				from = kept[0]!.col;
				if (text) text += " ";
				segments.push({ row, col: from, offset: text.length, text: kept.map((c) => c.ch).join("") });
				text += segments[segments.length - 1]!.text;
			}
		}
		row++;
	} while (row < kind.length && kind[row] === "text" && !isMessageStart(row) && !BULLET.test(plain[row]!.replace(BARS_ALL, " ").trim()));

	if (segments.length) paragraphs.push({ row: segments[0]!.row, col: segments[0]!.col });
	// Offset in the joined text -> spans on rows.
	const spansFor = (s: number, e: number): Span[] =>
		segments
			.map((seg) => {
				const a = Math.max(s, seg.offset) - seg.offset;
				const b = Math.min(e, seg.offset + seg.text.length) - seg.offset;
				if (b <= a) return undefined;
				const startCol = seg.col + visibleWidth(seg.text.slice(0, a));
				const endCol = seg.col + visibleWidth(seg.text.slice(0, b));
				return { row: seg.row, start: startCol, end: endCol };
			})
			.filter((x): x is Span => !!x);
	for (const [s, e] of sentenceBreaks(text)) {
		const spans = spansFor(s, e);
		if (spans.length) units.push({ start: { row: spans[0]!.row, col: spans[0]!.start }, spans, para: paragraphs.length - 1 });
	}
	return row;
}

// A table from row r: each run of │ rows between borders is a table row, cut into cells at the │ columns.
function buildTable(r: number, kind: string[], cells: { ch: string; col: number }[][], units: Unit[], paragraphs: Pos[]): number {
	while (r < kind.length && (kind[r] === "border" || kind[r] === "cell")) {
		if (kind[r] === "border") {
			r++;
			continue;
		}
		const top = r;
		while (r < kind.length && kind[r] === "cell") r++;
		const bottom = r - 1;
		const bars = cells[top]!.filter((c) => c.ch === "│").map((c) => c.col);
		const rowCells: Unit[] = [];
		for (let i = 0; i + 1 < bars.length; i++) {
			const box = { top, bottom, left: bars[i]!, right: bars[i + 1]! };
			const spans = range(top, bottom)
				.map((row) => {
					const span = extent(cells[row]!, box.left + 1, box.right);
					return span ? { row, start: span[0], end: span[1] } : undefined;
				})
				.filter((x): x is Span => !!x);
			if (spans.length) rowCells.push({ start: { row: spans[0]!.row, col: spans[0]!.start }, spans, box, para: paragraphs.length });
		}
		if (rowCells.length) paragraphs.push(rowCells[0]!.start);
		units.push(...rowCells);
	}
	return r;
}

// Join sentences on the same rendered row, including the spaces between them.
function paragraphSpans(units: Unit[]): Span[] {
	const out: Span[] = [];
	for (const unit of units) {
		for (const span of unit.spans) {
			const last = out.at(-1);
			if (!unit.box && last?.row === span.row) last.end = span.end;
			else out.push({ ...span });
		}
	}
	return out;
}

// Snap the cursor itself to text, not the nearest code border, table divider or gutter.
function textColumn(model: Model, row: number, col: number, step = 0): number {
	let left: number | undefined, right: number | undefined;
	for (const unit of model.byRow.get(row) ?? []) for (const span of unit.spans) {
		if (span.row !== row) continue;
		if (col >= span.start && col < span.end) return col;
		if (col < span.start) right = Math.min(right ?? Infinity, span.start);
		else left = Math.max(left ?? 0, span.end - 1);
	}
	if (left === undefined) return right ?? col;
	if (right === undefined) return left;
	return step ? (step > 0 ? right : left) : col - left <= right - col ? left : right;
}

// Prefer the direction of travel; at an edge, stop on the last readable row.
function land(model: Model, target: number, col: number, direction: number): Pos | undefined {
	const at = Math.max(0, Math.min(target, model.length - 1));
	for (const step of [direction, -direction]) {
		for (let row = at; row >= 0 && row < model.length; row += step) {
			if (model.byRow.has(row)) return { row, col: textColumn(model, row, col) };
		}
	}
	return undefined;
}

export class Reader {
	cursor: Pos | undefined;
	private model: Model | undefined;
	private goalCol = 0;
	private wholeParagraph = false;

	get active(): boolean {
		return this.cursor !== undefined;
	}

	stop(): void {
		this.cursor = undefined;
	}

	private load(rows: string[]): Model {
		if (!this.model || this.model.rows !== rows || this.model.length !== rows.length) {
			this.model = build(rows);
			if (this.cursor) this.cursor = land(this.model, this.cursor.row, this.cursor.col, 1);
		}
		return this.model;
	}

	// The unit under the cursor: a table cell's box, else a span on the row, else the nearest span on it.
	unitAt(rows: string[], pos: Pos): Unit | undefined {
		const candidates = this.load(rows).byRow.get(pos.row) ?? [];
		const inBox = candidates.find((u) => u.box && pos.col > u.box.left && pos.col < u.box.right);
		if (inBox) return inBox;
		let best: Unit | undefined;
		let distance = Infinity;
		for (const unit of candidates) {
			for (const span of unit.spans.filter((s) => s.row === pos.row)) {
				const d = pos.col < span.start ? span.start - pos.col : pos.col >= span.end ? pos.col - span.end + 1 : 0;
				if (d < distance) [best, distance] = [unit, d];
			}
		}
		return best;
	}

	// Target where the eyes most likely are: the unit nearest the middle of the
	// viewport (one that covers the middle row wins), else the last unit.
	start(rows: string[], top: number, height: number): void {
		const model = this.load(rows);
		this.wholeParagraph = false;
		const middle = top + Math.floor(height / 2);
		let unit: Unit | undefined;
		let distance = Infinity;
		for (let row = top; row < top + height; row++) {
			for (const candidate of model.byRow.get(row) ?? []) {
				const d = Math.abs(row - middle);
				if (d < distance) [unit, distance] = [candidate, d];
			}
		}
		unit ??= model.units[model.units.length - 1];
		this.cursor = unit && { ...unit.start };
		this.goalCol = this.cursor?.col ?? 0;
	}

	page(rows: string[], delta: number): void {
		this.wholeParagraph = false;
		const model = this.load(rows);
		if (this.cursor && delta) this.cursor = land(model, this.cursor.row + delta, this.goalCol, Math.sign(delta));
	}

	// One motion. Returns false when the key is not a reader motion.
	move(rows: string[], key: string, count = 1): boolean {
		const model = this.load(rows);
		const starts = model.units.map((u) => u.start);
		if (!starts.length) { this.stop(); return false; }
		let pos = this.cursor ?? starts[0]!;
		if (!model.byRow.has(pos.row)) pos = land(model, pos.row, this.goalCol, 1)!;
		// Forward: the next start after the cursor. Back: the current unit's own start first, as in vim.
		const jump = (list: Pos[], dir: number, current?: Pos) =>
			dir > 0
				? (list.find((p) => before(pos, p)) ?? pos)
				: current && before(current, pos)
					? current
					: ([...list].reverse().find((p) => before(p, pos)) ?? pos);
		const motions: Record<string, () => Pos> = {
			h: () => ({ row: pos.row, col: textColumn(model, pos.row, pos.col - 1, -1) }),
			l: () => ({ row: pos.row, col: textColumn(model, pos.row, pos.col + 1, 1) }),
			j: () => land(model, pos.row + 1, this.goalCol, 1)!,
			k: () => land(model, pos.row - 1, this.goalCol, -1)!,
			"]": () => jump(starts, 1),
			"[": () => jump(starts, -1, this.unitAt(rows, pos)?.start),
			"}": () => jump(model.paragraphs, 1),
			"{": () => jump(model.paragraphs, -1),
			")": () => jump(model.messages, 1),
			"(": () => jump(model.messages, -1),
			gg: () => starts[0]!,
			G: () => starts[starts.length - 1]!,
			"0": () => ({ row: pos.row, col: textColumn(model, pos.row, 0) }),
			$: () => ({ row: pos.row, col: textColumn(model, pos.row, Infinity) }),
		};
		const motion = motions[key];
		if (!motion) return false;
		this.wholeParagraph = key === "{" || key === "}";
		for (let n = 0; n < count; n++) pos = motion();
		this.cursor = { ...pos };
		if (key !== "j" && key !== "k") this.goalCol = pos.col;
		return true;
	}

	private lit(rows: string[]): Span[] {
		const unit = this.cursor && this.unitAt(rows, this.cursor);
		if (!unit) return [];
		const paragraph = this.wholeParagraph && this.load(rows).byPara.get(unit.para);
		return paragraph ? paragraphSpans(paragraph) : unit.spans;
	}

	// The lit text, for copying.
	text(rows: string[]): string {
		return this.selection(rows)?.text ?? "";
	}

	selection(rows: string[]): { spans: Span[]; text: string } | undefined {
		const plain = this.load(rows).plain;
		const spans = this.lit(rows);
		return spans.length ? { spans, text: spanText((r) => plain[r], spans) } : undefined;
	}

	matches(rows: string[], spans: Span[], text: string): boolean {
		const model = this.load(rows);
		return spans.length > 0 && spans.every(s => model.byRow.has(s.row)) && spanText(r => model.plain[r], spans) === text;
	}

	locate(rows: string[], text: string, near: number): Span[] | undefined {
		const model = this.load(rows);
		if (!model.texts) {
			const texts = new Map<string, Span[][]>();
			const add = (spans: Span[]) => {
				const key = spanText((r) => model.plain[r], spans);
				texts.set(key, [...(texts.get(key) ?? []), spans]);
			};
			for (const unit of model.units) add(unit.spans);
			for (const units of model.byPara.values()) {
				add(paragraphSpans(units));
				add(units.flatMap((u) => u.spans)); // older notes joined sentences with a single space
			}
			model.texts = texts;
		}
		const found = model.texts.get(text) ?? [];
		return found.reduce<Span[] | undefined>((best, spans) => (!best || Math.abs(spans[0]!.row - near) < Math.abs(best[0]!.row - near) ? spans : best), undefined);
	}

	paint(screen: string[], rows: string[], box: any, scrollTop: number, theme: Theme, hardware = false): string[] {
		const model = this.load(rows);
		if (!this.cursor || !box?.rect) return screen;
		const lit = this.lit(rows);
		const { rect } = box;
		const out = [...screen];
		const apply = (spans: Span[], open: string) => {
			for (const span of spans) {
				const y = rect.y + span.row - scrollTop;
				if (y < rect.y || y >= rect.y + rect.height || out[y] === undefined) continue;
				out[y] = paintColumns(out[y]!, rect.x + span.start, rect.x + span.end, open);
			}
		};
		apply(lit, readerBackground(theme));
		// A cursor cell may be part of a wide glyph. Never split that glyph to paint it.
		const { row, col } = this.cursor;
		const glyph = chars(model.plain[row]!).findLast(c => c.col <= col)!;
		const y = rect.y + row - scrollTop;
		const shown = y >= rect.y && y < rect.y + rect.height && out[y] !== undefined;
		if (!hardware || !shown) {
			apply([{ row, start: glyph.col, end: glyph.col + visibleWidth(glyph.ch) }], "\x1b[7m");
			return out;
		}
		const x = rect.x + glyph.col;
		const moved = out.map((line) => line.replace(FOCUSED_CURSOR, "$1"));
		const line = moved[y]!;
		const width = visibleWidth(line);
		const head = sliceByColumn(line, 0, x, true);
		moved[y] = `${head}${" ".repeat(Math.max(0, x - visibleWidth(head)))}${CURSOR_MARKER}${sliceByColumn(line, x, Math.max(0, width - x), true)}`;
		return moved;
	}
}

// The reader's original highlight: accent blended into the page, leaving text colors alone.
function readerBackground(theme: Theme): string {
	const rgb = (ansi = "") => /\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(ansi)?.slice(1).map(Number);
	const page = rgb(theme.getBgAnsi?.("customMessageBg"));
	const accent = rgb(theme.getFgAnsi?.("accent"));
	if (!page || !accent) return theme.getBgAnsi?.("selectedBg") || "\x1b[7m";
	return `\x1b[48;2;${page.map((p, i) => Math.round(p + (accent[i]! - p) * 0.34)).join(";")}m`;
}

// Wrap columns [start, end) of a line in `open`, re-opening it after every escape inside,
// then `close` it; without one, restore whatever background was active at `end`.
export function paintColumns(line: string, start: number, end: number, open: string, close?: string): string {
	const width = visibleWidth(line);
	if (end <= start || start >= width) return line;
	end = Math.min(end, width);
	const head = sliceByColumn(line, 0, start, true);
	const body = sliceByColumn(line, start, end - start, true);
	const tail = sliceByColumn(line, end, width - end, true);
	const restore = close ?? (open === "\x1b[7m" ? "\x1b[27m" : lastBackground(head + body));
	return `${head}${open}${body.replace(SGR, (code) => code + open)}${restore}${tail}`;
}

// The last background colour set in a string, or the default.
export function lastBackground(text: string): string {
	let bg = "\x1b[49m";
	for (const code of text.match(/\x1b\[[0-9;:]*m/g) ?? []) {
		const params = code.slice(2, -1).split(";");
		for (let i = 0; i < params.length; i++) {
			const p = params[i];
			if (p === "0" || p === "" || p === "49") bg = "\x1b[49m";
			else if (p === "38" || p === "48" || p === "58") {
				// RGB channels and palette indices are data, not independent style codes.
				const args = params[i + 1] === "2" ? 4 : params[i + 1] === "5" ? 2 : 0;
				if (p === "48" && args) bg = `\x1b[${params.slice(i, i + args + 1).join(";")}m`;
				i += args;
			} else if (/^(4[0-7]|10[0-7])$/.test(p!)) bg = `\x1b[${p}m`;
		}
	}
	return bg;
}

// Exported for tests.
export const _test = { build, sentenceBreaks };
