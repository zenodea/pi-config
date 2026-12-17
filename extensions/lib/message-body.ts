import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, type MarkdownOptions, type MarkdownTheme, Spacer, type TuiMouseEvent, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { noteInk, parseSent } from "./notes.ts";
import { BODY_MARK, CODE_MARK, SKIP_MARK } from "./reader.ts";

export interface Paint extends Partial<Pick<Theme, "colors" | "getColorMode">> {
	fg(color: any, text: string): string;
	bg(color: any, text: string): string;
	bold(text: string): string;
	inverse(text: string): string;
	italic?(text: string): string;
}

export const inked = (theme: Paint, color: string, text: string) => color.startsWith("\x1b") ? `${color}${text}\x1b[39m` : theme.fg(color, text);
export const badge = (theme: Paint, color: string, letter: string) => theme.inverse(inked(theme, color, theme.bold(` ${letter} `)));
const initials = new Intl.Segmenter();
export function authorLine(theme: Paint, name: string, color: string, at?: number | string): string {
	const time = at ? new Date(at).toTimeString().slice(0, 5) : "";
	return `${badge(theme, color, initials.segment(name).containing(0)?.segment.toUpperCase() ?? "")} ${theme.bold(inked(theme, color, name))}${time ? `  ${theme.fg("dim", time)}` : ""}`;
}

/** Transcript headers don't need a new timestamp, initial and width calculation on every keystroke. */
export function authorHeader(theme: Paint, name: string, color: string, at?: number | string, mark = "") {
	let cached: { width: number; lines: string[] } | undefined;
	return {
		render(width: number) {
			if (cached?.width !== width) cached = { width, lines: [mark + SKIP_MARK + truncateToWidth(authorLine(theme, name, color, at), width, "…")] };
			return cached.lines;
		},
		invalidate() { cached = undefined; },
	};
}

/** Draw just the visible strip of an inline Kitty image in a scrolling column. */
export function clipPicture(line: string, picture: { rows: number; height: number }, hidden: number, shown: number): string | undefined {
	const controls = /\x1b_G([^;]*);/.exec(line);
	if (!controls || !picture.height) return undefined;
	const from = Math.floor((picture.height * hidden) / picture.rows);
	const to = Math.min(picture.height, Math.ceil((picture.height * (hidden + shown)) / picture.rows));
	const kept = controls[1]!.split(",").filter((control) => !/^[yhr]=/.test(control));
	return `${line.slice(0, controls.index)}\x1b_G${[...kept, `y=${from}`, `h=${Math.max(1, to - from)}`, `r=${shown}`].join(",")};${line.slice(controls.index + controls[0].length)}`;
}

const CODE = new RegExp(`${CODE_MARK}(\\d+)\x07`);
export class CodeBoxes {
	private codes = new Map<number, string>();
	private ids = new Map<string, number>();
	private next = 0;
	mark(code: string): string {
		if (!this.ids.has(code)) {
			this.ids.set(code, this.next);
			this.codes.set(this.next++, code);
		}
		return `${CODE_MARK}${this.ids.get(code)}\x07`;
	}
	at(line: string): string | undefined {
		const key = CODE.exec(line);
		return key ? this.codes.get(Number(key[1])) : undefined;
	}
	/** Discard earlier versions of a streaming code block once the new frame replaces them. */
	keep(lines: readonly string[]): void {
		if (!this.codes.size) return;
		const shown = new Set(lines.map(line => this.at(line)));
		for (const [id, text] of this.codes) if (!shown.has(text)) { this.codes.delete(id); this.ids.delete(text); }
	}
}

const bodyIndent = (width: number) => Math.max(0, Math.min(4, width - 2));

/** Let Pi parse, highlight and wrap Markdown. Only a code token gets a box in place of its fences. */
class BodyText {
	private md: Markdown;
	private theme: Paint;
	private boxes: CodeBoxes;
	private copy?: (text: string) => void;
	private last?: { source: readonly string[]; width: number; lines: string[] };
	private updated = false;
	private readonly readable: boolean;

	constructor(text: string, theme: Paint, markdown: MarkdownTheme, boxes: CodeBoxes, copy?: (text: string) => void, options?: MarkdownOptions, readable = false) {
		this.readable = readable;
		this.theme = theme;
		this.boxes = boxes;
		this.copy = copy;
		this.md = new Markdown(text.trim(), 0, 0, { ...markdown, codeBlockIndent: "" }, undefined, options);
		// Pi has no block renderer hook. Keep the adaptation local to this Markdown instance.
		const md = this.md as any;
		const native = md.renderToken;
		if (typeof native !== "function") return;
		md.renderToken = function (token: { type: string; text: string; lang?: string }, width: number, next?: string, style?: unknown) {
			if (token.type !== "code" || width < 6) return native.call(this, token, width, next, style);
			const source: string[] = native.call(this, token, width, undefined, style);
			const rows = source.slice(1, -1).flatMap(line => wrapTextWithAnsi(line, width - 4));
			const lang = /^([\w.+#-]+)(?:\s|$)/.exec(token.lang?.trim() ?? "")?.[1] ?? "";
			const label = truncateToWidth(lang, width - 6, "…");
			const wide = Math.min(width - 4, rows.reduce((n, row) => Math.max(n, visibleWidth(row)), Math.max(8, visibleWidth(label) + 2)));
			const corner = label ? ` ${label} ┄` : "";
			const top = `╭${"┄".repeat(wide + 2 - visibleWidth(corner))}${corner}╮`;
			const mark = boxes.mark(token.text);
			const edge = (s: string) => theme.fg("borderMuted", s);
			return [mark + edge(top), ...rows.map(line => `${mark}${edge("┆")} ${line}${" ".repeat(Math.max(0, wide - visibleWidth(line)))} ${edge("┆")}`), mark + edge(`╰${"┄".repeat(wide + 2)}╯`), ...(next && next !== "space" ? [""] : [])];
		};
	}

	setText(text: string): void {
		this.md.setText(text.trim());
		this.updated = true;
	}

	render(width: number): string[] {
		const indent = bodyIndent(width);
		const source = this.md.render(width - indent);
		if (this.updated) { this.boxes.keep(source); this.updated = false; }
		if (this.last?.source === source && this.last.width === width) return this.last.lines;
		const prefix = (this.readable ? BODY_MARK : "") + " ".repeat(indent);
		const lines = source.map(line => prefix + line.replace(/(^|[\s(])@([a-z0-9_-]+)/gi, (_, pre, name) => pre + this.theme.fg("mdLink", `@${name}`)));
		this.last = { source, width, lines };
		return lines;
	}
	handleMouse(event: TuiMouseEvent) {
		if (event.type === "click" && event.button === "left" && this.copy) {
			const code = this.boxes.at(this.last?.lines[event.y] ?? "");
			if (code !== undefined) { this.copy(code); return { handled: true }; }
		}
		const indent = bodyIndent(event.width);
		return (this.md as any).handleMouse?.({ ...event, width: event.width - indent, x: event.x - indent });
	}
	invalidate() { this.md.invalidate(); this.last = undefined; }
}

/** The content below an author, including the wire format of sent reading-mode comments. */
export class MessageBody extends Container {
	private streaming?: BodyText;
	/** Keep Pi's parsed and highlighted blocks when only the tail of an assistant reply changes. */
	updateText(text: string): boolean {
		if (!this.streaming || parseSent(text)) return false;
		this.streaming.setText(text);
		return true;
	}

	constructor(text: string, theme: Paint, markdown: MarkdownTheme, sharedBoxes?: CodeBoxes, copy?: (text: string) => void, options?: MarkdownOptions, readable = false) {
		super();
		const boxes = sharedBoxes ?? new CodeBoxes();
		const body = (s: string) => new BodyText(s, theme, markdown, boxes, copy, options, readable);
		const sent = parseSent(text);
		if (!sent) {
			const child = body(text);
			if (!sharedBoxes) this.streaming = child;
			this.addChild(child);
			return;
		}
		for (const [i, note] of sent.notes.entries()) {
			if (i) this.addChild(new Spacer(1));
			this.addChild({ invalidate() {}, render(width) {
				const quote = truncateToWidth(note.quote, Math.max(1, width - 8), "…");
				return [truncateToWidth(`    ${noteInk(theme, note.n, "▎")} ${theme.fg("dim", theme.italic?.(quote) ?? quote)}`, width, "")];
			} });
			this.addChild(body(note.text));
		}
		if (sent.rest.trim()) { this.addChild(new Spacer(1)); this.addChild(body(sent.rest)); }
	}
}
