/**
 * Modal Editor - vim mode for pi's prompt. Starts in normal mode; Escape goes to
 * normal, and in normal mode passes through (aborts the agent, etc.).
 *   counts      3w 2dd 5x d2w ...
 *   move        h j k l  w b e W B E  0 ^ $  gg G  f F t T ; ,  %  [ ] sentences  { } paragraphs
 *               (k on the first line and j on the last browse prompt history)
 *   operators   d c y + any motion or text object; dd cc yy for lines
 *   objects     iw aw iW aW  i" a" i' a' i` a`  i( a( ib  i[ a[  i{ a{ iB  i< a<  is as  ip ap
 *   edit        x X s S D C Y  p P  J  ~  r{char}  u  ctrl+r redo  . repeat
 *   insert      i a I A o O
 *   select      v / V, then motions, text objects or o; y d x c s ~ u U J p act on it
 *   transcript  ctrl+u / ctrl+d half page, ctrl+b / ctrl+f page, ctrl+y / ctrl+e line
 *   reading     f jumps to a visible character. [ ] { } enter even with a draft; with an empty prompt any reading motion enters.
 *               A cursor walks the transcript and lights up the sentence or table cell under it (lib/reader.ts):
 *               h j k l move   [ ] sentences   { } paragraphs   ( ) messages
 *               gg G first / last   0 $ line   v/V select a range   y copy   c comment   Escape clear, then hide
 *   voice       alt+v, or space in normal mode (voice/): what I say lands at the cursor while the label says LISTEN
 * Also: the terminal cursor's shape shows the mode, pi's working indicator sits on
 * the top border, footer.ts's status line is drawn into the bottom border, and the
 * terminal title drops pi's "π - " prefix.
 */

import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AutocompleteProvider, getKeybindings, type KeyId, matchesKey, type OverlayHandle, type OverlayOptions, renderFakeCursor, type SelectList, truncateToWidth, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { CHECK_DRAFTS, draftPaste, DraftViewport, draftWidth } from "./lib/draft-box.ts";
import { clearFiles, DraftFiles, filePaste, fileView, sourceColumn } from "./lib/file-chips.ts";
import { COPIED_LABEL, COPY_TRANSCRIPT, liveTheme, transcript, type Transcript } from "./lib/live.ts";
import { onTranscriptPaint } from "./lib/transcript-paint.ts";
import type { TypingBox } from "./lib/chat-screen.ts";
import { transcriptCode } from "./lib/message-body.ts";
import { chip, noteInk, type Editing, MAX_NOTE_WIDTH, NOTE_BOX, type Note, Notes, type ReadTarget } from "./lib/notes.ts";
import { paintColumns, Reader } from "./lib/reader.ts";
import { STATUS_LINE, type StatusHit } from "./lib/status-line.ts";
import { takeBackOnEscape } from "./lib/take-back.ts";
import { watchTranscriptInput } from "./lib/transient-selection.ts";
import { highlightSlashRow, slashAtCursor, slashCompletion } from "./lib/slash-completion.ts";
import { characters, type Find, firstNonBlank, lastChar, lineEnd, lineStart, type Range, type Target, toLineCol, toOffset } from "./lib/vim.ts";

const reader = new Reader();
const notes = new Notes(reader);
const READER_KEYS = new Set(["h", "j", "k", "l", "[", "]", "{", "}", "(", ")", "gg", "G", "0", "$"]);
const READER_MARGIN = 2;

// voice/ finds the editor's hear() here.
const HEAR = Symbol.for("dotfiles.pi.hear");
const VOICE = Symbol.for("dotfiles.pi.voice");
const VIM_BOX = Symbol.for("dotfiles.pi.vim-box");
const DIM = "\x1b[2m";
const DIM_OFF = "\x1b[22m";

// DECSCUSR cursor shapes (steady), and the reset to the terminal's default.
const CURSOR_SHAPE = { insert: "\x1b[6 q", normal: "\x1b[2 q", visual: "\x1b[2 q", vline: "\x1b[2 q" };
const CURSOR_SHAPE_RESET = "\x1b[0 q";
const UP = "\x1b[A";
const DOWN = "\x1b[B";

const MODE_LABEL = { insert: " INSERT ", normal: " NORMAL ", visual: " VISUAL ", vline: " V-LINE ", reading: " REVIEW ", search: " SEARCH ", listening: " LISTEN " };
// Theme colours each mode's label may be filled with, first choice first. A choice that
// looks the same as NORMAL's accent is skipped, so the modes never share a colour.
const MODE_COLORS = {
	normal: ["accent"],
	insert: ["success", "warning"],
	visual: ["syntaxKeyword", "error"],
	vline: ["syntaxKeyword", "error"],
	reading: ["syntaxFunction", "syntaxNumber"],
	search: ["warning", "syntaxNumber"],
	listening: ["error", "warning"],
} as const;

// A command that is still being typed: a count, an operator, g, f/t/r, or i/a of a text object.
const UNFINISHED = /^(g|[fFtTr]|[ia])$/;

// Transcript scrolling, in viewport fractions (or single lines).
const SCROLLS: [key: KeyId, pages: number, lines: number][] = [
	["ctrl+u", -0.5, 0],
	["ctrl+d", 0.5, 0],
	["ctrl+b", -1, 0],
	["ctrl+f", 1, 0],
	["ctrl+y", 0, -1],
	["ctrl+e", 0, 1],
];

// Like Pi's fullscreen page keys and Rip, leave four rows of overlap on a full page.
function pageRows(pages: number, height: number): number {
	return Math.sign(pages) * Math.max(1, Math.abs(pages) === 1 ? height - 4 : Math.floor(height / 2));
}

// Reading, search and listening are labels, not separate Vim modes.
type Mode = Exclude<keyof typeof MODE_LABEL, "reading" | "search" | "listening">;
type Snapshot = { text: string; pos: number };
type Change = { keys: string; typed: string[] };

class ModalEditor extends CustomEditor {
	takeBack?: () => boolean;
	idle?: () => boolean;
	private submitted?: { prompt: string; restore: () => string };
	captureDraft(prompt: string): (() => string) | undefined {
		const sent = this.submitted;
		this.submitted = undefined;
		return sent?.prompt === prompt ? sent.restore : undefined;
	}

	protected reads = true;
	reading: ReadTarget | undefined = {
		get active() {
			return reader.active;
		},
		get jumping() { return !!reader.jump; },
		read: (command, count) => this.read(command, count),
		cancelSelection: () => reader.cancelSelection(),
		stop: () => {
			if (reader.active) {
				// Release the hold without moving: Pi resumes following only at the end.
				const view = (this.tui as any).getPrimaryScrollView?.();
				view?.scrollTo(view.scrollTop);
			}
			reader.stop();
		},
		jumpKey: data => {
			const found = transcript(this.tui);
			if (!found?.box.rect) return reader.cancelJump();
			const { rows, view, box } = found;
			const width = view.getContentWidth?.(box.rect.width) ?? box.rect.width;
			if (reader.jumpKey(data, rows, view.scrollTop, view.viewportHeight, width)) view.scrollTo(view.scrollTop, { disableFollow: true });
			return true;
		},
	};
	protected mode: Mode = "normal";
	private keys = "";
	// Where a selection started; the cursor is its other end.
	private anchor = 0;
	// The column j and k aim for.
	private goal = 0;
	private register = { text: "", linewise: false };
	private lastFind: Find | undefined;
	private undos: Snapshot[] = [];
	private redos: Snapshot[] = [];
	// The last change, for "."; an insert-mode change keeps what was typed.
	private lastChange: Change | undefined;
	private typing: Change | undefined;
	private replaying = false;
	// The phrase voice/ is writing: where it sits, and how many characters at its end the
	// model may still change (drawn dim). `skip` is how much of what was said is already
	// plain text; `mute` waits for a phrase that was cut off to settle.
	private heard: { at: number; text: string; dim: number; skip: number; mute: boolean } | undefined;

	private chars(t: string) {
		return characters(t, /[^\x00-\x7f]|\[paste #/.test(t) ? (this as any).segment(t, "grapheme") : undefined);
	}

	// The cursor as an offset into the text.
	private get pos(): number {
		const { line, col } = this.getCursor();
		return toOffset(this.getText(), line, col);
	}

	// Move the cursor; outside insert mode it stays on a character.
	private place(pos: number): void {
		const t = this.getText();
		pos = Math.max(0, Math.min(pos, t.length));
		if (this.mode !== "insert") pos = this.chars(t).step(Math.min(pos, lastChar(t, pos)));
		const { line, col } = toLineCol(t, pos);
		const state = (this as any).state;
		state.cursorLine = line;
		state.cursorCol = col;
		this.tui.requestRender();
	}

	// Keep the parent list for painting only: pi draws an immediate frame after the
	// keypress, before the child lookup can replace the menu it just closed.
	private parentList?: SelectList;

	override get capturesViewportInput(): boolean {
		return !!this.reading?.jumping || !!this.parentList || super.capturesViewportInput;
	}

	private descend(): void {
		const editor = this as any;
		const parent = this.parentList = editor.autocompleteList;
		queueMicrotask(() => {
			if (this.parentList !== parent) return;
			const { line, col } = this.getCursor();
			if (this.mode === "insert" && this.getLines()[line]?.[col - 1] === "/") editor.forceFileAutocomplete?.();
			const release = () => {
				if (parent && this.parentList === parent) {
					this.parentList = undefined;
					this.tui.requestRender();
				}
			};
			Promise.resolve(editor.autocompleteRequestTask).then(release, release);
		});
	}

	private attachments = new DraftFiles();
	cwd = process.cwd();
	override setAutocompleteProvider(provider: AutocompleteProvider): void {
		this.parentList = undefined;
		super.setAutocompleteProvider(slashCompletion(provider, () => this.descend(), this.cwd, this.attachments));
		// pi-tui reserves '/' and strips it from provider.triggerCharacters. Extend its
		// per-editor matcher so typing and backspacing use the normal menu lifecycle.
		const editor = this as any;
		if (editor.autocompleteTriggerPattern instanceof RegExp && Array.isArray(editor.autocompleteTriggerCharacters)) {
			editor.autocompleteTriggerCharacters.push("/");
			editor.autocompleteTriggerPattern = new RegExp(`${editor.autocompleteTriggerPattern.source}|${slashAtCursor.source}`, "u");
		}
	}

	private pastedFiles(text: string, clipboard: boolean): string | undefined {
		if (!this.reads || /^\s*!/.test(this.getText())) return;
		const { line, col } = this.getCursor();
		const row = this.getLines()[line] ?? "";
		this.attachments.sync(this.getText());
		return filePaste(text, row.slice(0, col), row.slice(col), clipboard, this.attachments, this.pos);
	}

	override setText(text: string): void {
		this.attachments.sync("");
		super.setText(text);
	}

	override insertTextAtCursor(text: string): void {
		super.insertTextAtCursor(this.pastedFiles(text, true) ?? text);
	}

	protected base(data: string): void {
		if (this.reads && notes.pending.length && !this.getText() && kit?.kb.matches(data, "app.exit")) return;
		const paste = draftPaste(data);
		const files = paste && this.pastedFiles(paste, false);
		if (files) return super.insertTextAtCursor(files);
		super.handleInput(data);
	}

	// Replace the text but keep pi's store of large pastes, which setText clears.
	private write(text: string): void {
		const editor = this as any;
		const pastes = new Map(editor.pastes ?? []);
		const counter = editor.pasteCounter;
		super.setText(text);
		for (const [id, paste] of pastes) editor.pastes?.set(id, paste);
		if (counter !== undefined) editor.pasteCounter = counter;
	}

	private snapshot(): void {
		this.undos.push({ text: this.getText(), pos: this.pos });
		this.redos = [];
	}

	private change(text: string, pos: number, keys?: string): void {
		this.snapshot();
		this.write(text);
		this.place(pos);
		if (keys && !this.replaying) this.lastChange = { keys, typed: [] };
	}

	private stepHistory(redo: boolean, count: number): void {
		const [from, to] = redo ? [this.redos, this.undos] : [this.undos, this.redos];
		for (let i = 0; i < count && from.length; i++) {
			const snap = from.pop()!;
			to.push({ text: this.getText(), pos: this.pos });
			this.write(snap.text);
			this.place(snap.pos);
		}
	}

	// Enter insert mode; a command that already changed the text has taken its snapshot.
	protected insert(keys: string, snapshot = true): void {
		if (snapshot) this.snapshot();
		this.mode = "insert";
		this.typing = this.replaying ? undefined : { keys, typed: [] };
	}

	private stopInsert(): void {
		this.mode = "normal";
		const top = this.undos[this.undos.length - 1];
		if (top && top.text === this.getText()) this.undos.pop();
		if (this.typing?.keys) this.lastChange = this.typing;
		this.typing = undefined;
		const p = this.pos;
		this.place(p > lineStart(this.getText(), p) ? p - 1 : p);
	}

	// "." runs the last change again, typed text included.
	private repeat(count: number): void {
		const change = this.lastChange;
		if (!change) return;
		this.replaying = true;
		try {
			for (let i = 0; i < count; i++) {
				this.run(change.keys);
				if (this.mode !== "insert") continue;
				for (const data of change.typed) this.base(data);
				this.stopInsert();
			}
		} finally {
			this.replaying = false;
		}
	}

	// voice/ dictates through this while it listens; a call without words ends it. A phrase
	// goes after the cursor (at it in insert mode) and is rewritten there until it settles;
	// the next one starts at the cursor again, wherever I have moved it meanwhile.
	hear = (words?: { done: string; guess: string }): void => {
		this.tui.requestRender();
		if (!words) return void (this.heard = undefined);
		const t = this.getText();
		const h = (this.heard ??= { at: 0, text: "", dim: 0, skip: 0, mute: false });
		// The phrase being spoken was edited or sent: it stays as it is, and is not written again.
		if (t.slice(h.at, h.at + h.text.length) !== h.text) Object.assign(h, { text: "", dim: 0, mute: true });
		if (h.mute && (!words.guess || words.done.length > h.skip)) Object.assign(h, { skip: words.done.length, mute: false });
		if (h.mute) return;
		const said = [words.done.slice(h.skip).trim(), words.guess].filter(Boolean).join(" ");
		if (!said && !h.text) return;
		const at = h.text ? h.at : this.mode === "insert" || !t ? this.pos : this.chars(t).step(this.pos, 1);
		if (!h.text) this.snapshot();
		const text = said && (at > 0 && !/\s/.test(t[at - 1]!) ? " " : "") + said;
		this.write(t.slice(0, at) + text + t.slice(at + h.text.length));
		// A settled phrase is plain text from here on.
		this.heard = words.guess ? { ...h, at, text, dim: words.guess.length } : { at: 0, text: "", dim: 0, skip: words.done.length, mute: false };
		this.place(at + text.length);
		this.reading?.stop();
	};

	// [from, to) of the visual selection; V takes whole lines.
	private selected(): Range {
		const t = this.getText();
		const [a, b] = [Math.min(this.anchor, this.pos), Math.max(this.anchor, this.pos)];
		return this.mode === "vline" ? [lineStart(t, a), lineEnd(t, b), true] : [a, this.chars(t).step(b, 1)];
	}

	// count whole lines from the cursor's line.
	private lines(count: number): Range {
		const t = this.getText();
		let end = lineEnd(t, this.pos);
		for (let i = 1; i < count && end < t.length; i++) end = lineEnd(t, end + 1);
		return [lineStart(t, this.pos), end, true];
	}

	// The range an operator takes from the cursor to a motion's target.
	private span(target: Target, op: string, key: string, count: number): Range {
		const t = this.getText();
		const p = this.pos;
		// cw on a word acts like ce: the space after it stays.
		if (op === "c" && /^[wW]$/.test(key) && !/\s/.test(t[p] ?? " ")) target = this.chars(t).motion(p, key === "w" ? "e" : "E", count, false, 0)!;
		let [from, to] = p <= target.pos ? [p, target.pos] : [target.pos, p];
		if (target.inclusive) to = this.chars(t).step(to, 1);
		// dw on a line's last word stops at the line end.
		if (/^[wW]$/.test(key) && to > lineEnd(t, from)) to = lineEnd(t, from);
		return [from, to, target.linewise];
	}

	private operate(op: string, [from, to, linewise]: Range, keys: string): void {
		const t = this.getText();
		if (linewise) [from, to] = [lineStart(t, from), lineEnd(t, to)];
		const text = t.slice(from, to) + (linewise ? "\n" : "");
		this.register = { text, linewise: !!linewise };
		if (op === "y") {
			(this.tui as any).copyTextToClipboard?.((this as any).expandPasteMarkers(text));
			return this.place(linewise ? this.pos : from);
		}
		// Deleting whole lines takes a newline with them; changing them leaves an empty line.
		if (linewise && op === "d") {
			if (to < t.length) to++;
			else if (from > 0) from--;
		}
		const next = t.slice(0, from) + t.slice(to);
		this.change(next, linewise && op === "d" ? firstNonBlank(next, Math.min(from, next.length)) : from, op === "c" ? undefined : keys);
		if (op === "c") {
			this.insert(keys, false);
			this.place(from);
		}
	}

	private paste(before: boolean, count: number, keys: string): void {
		const { text, linewise } = this.register;
		if (!text) return;
		const t = this.getText();
		const p = this.pos;
		const body = text.repeat(count);
		if (linewise) {
			const at = before ? lineStart(t, p) : lineEnd(t, p);
			const added = before ? body : `\n${body.slice(0, -1)}`;
			const next = t.slice(0, at) + added + t.slice(at);
			return this.change(next, firstNonBlank(next, before ? at : at + 1), keys);
		}
		const at = before ? p : Math.min(this.chars(t).step(p, 1), lineEnd(t, p));
		this.change(t.slice(0, at) + body + t.slice(at), at + body.length - 1, keys);
	}

	// Rewrite a range: toggle, lower or upper case.
	private recase([from, to]: Range, how: string, keys?: string): void {
		const t = this.getText();
		const flip = (ch: string) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase());
		const part = t.slice(from, to);
		const cased = [...(this as any).segment(part, "grapheme")].map(({ segment: ch }) =>
			ch.startsWith("[paste #") ? ch : how === "u" ? ch.toLowerCase() : how === "U" ? ch.toUpperCase() : flip(ch)).join("");
		this.change(t.slice(0, from) + cased + t.slice(to), how === "~" && keys ? to : from, keys);
	}

	// Join the lines of [from, to] (at least two), with one space where each break was.
	private join([from, to]: Range, keys?: string): void {
		const t = this.getText();
		const end = Math.max(lineEnd(t, to), lineEnd(t, lineEnd(t, from) + 1));
		if (lineEnd(t, from) >= t.length) return;
		this.change(t.slice(0, from) + t.slice(from, end).replace(/\n[ \t]*/g, " ") + t.slice(end), lineEnd(t, from), keys);
	}

	private moveTo(target: Target, key: string): void {
		if (target.find) this.lastFind = target.find;
		this.place(target.pos);
		if (key === "$") this.goal = Number.POSITIVE_INFINITY;
		else if (key !== "j" && key !== "k") this.goal = this.chars(this.getText()).column(this.pos);
	}

	// One key of a normal or visual command; runs once the command is complete.
	private feed(data: string): void {
		this.keys += data;
		if (this.run(this.keys) !== "more") this.keys = "";
	}

	private run(keys: string): "more" | void {
		const t = this.getText();
		const p = this.pos;
		if (this.mode === "visual" || this.mode === "vline") return this.visualKey(keys);
		if (keys === " ") return void (globalThis as any)[VOICE]?.toggle(this.hear);

		const reading = this.reading;
		const browse = !t.trim() || reading?.active;
		if (reading?.active && /^([1-9]\d*)?[cvV]$/.test(keys)) return void reading.read(keys.at(-1)!, 1);
		if (reading && browse && /^([1-9]\d*)?y$/.test(keys)) return void reading.read("y", 1);
		const m = /^([1-9]\d*)?(?:([dcy])([1-9]\d*)?)?([\s\S]*)$/.exec(keys)!;
		const hasCount = Boolean(m[1] || m[3]);
		const count = Number(m[1] ?? 1) * Number(m[3] ?? 1);
		const op = m[2];
		const rest = m[4]!;
		if (!rest || (UNFINISHED.test(rest) && (op || !/^[ia]$/.test(rest)))) return "more";
		if (reading && !op && READER_KEYS.has(rest) && (browse || "[]{}".includes(rest))) {
			if (reading.read(rest, count) && (reading.active || !t)) return;
		}
		// A draft-only command hands the cursor back to the editor before it moves or edits.
		if (reading?.active) reading.stop();

		if (op && rest === op) return this.operate(op, this.lines(count), keys);
		if (op && /^[ia].$/.test(rest)) {
			const range = this.chars(t).object(p, rest);
			return range && this.operate(op, range, keys);
		}
		// k on the first line and j on the last browse prompt history, as before.
		const { line } = toLineCol(t, p);
		if (this.reads && !op && count === 1 && ((rest === "k" && line === 0) || (rest === "j" && lineEnd(t, p) >= t.length))) return this.base(rest === "k" ? UP : DOWN);
		const target = this.chars(t).motion(p, rest, count, hasCount, this.goal, this.lastFind);
		if (target && op) return this.operate(op, this.span(target, op, rest, count), keys);
		if (target) return this.moveTo(target, rest);
		if (!op) this.command(rest, count, keys);
	}

	private command(key: string, count: number, keys: string): void {
		const t = this.getText();
		const p = this.pos;
		const [start, end] = [lineStart(t, p), lineEnd(t, p)];
		switch (key) {
			case "i":
				return this.insert(keys);
			case "a":
				this.insert(keys);
				return this.place(Math.min(this.chars(t).step(p, 1), end));
			case "I":
				this.insert(keys);
				return this.place(firstNonBlank(t, p));
			case "A":
				this.insert(keys);
				return this.place(end);
			case "o":
			case "O": {
				const at = key === "o" ? end : start;
				this.change(`${t.slice(0, at)}\n${t.slice(at)}`, key === "o" ? at + 1 : at);
				this.insert(keys, false);
				return this.place(key === "o" ? at + 1 : at);
			}
			case "x":
				return end > start ? this.operate("d", [p, Math.min(end, this.chars(t).step(p, count))], keys) : undefined;
			case "X":
				return p > start ? this.operate("d", [Math.max(start, this.chars(t).step(p, -count)), p], keys) : undefined;
			case "s":
				return this.operate("c", [p, Math.min(end, this.chars(t).step(p, count))], keys);
			case "S":
				return this.operate("c", this.lines(count), keys);
			case "D":
			case "C":
				return this.operate(key === "D" ? "d" : "c", [p, this.lines(count)[1]], keys);
			case "Y":
				return this.operate("y", this.lines(count), keys);
			case "p":
			case "P":
				return this.paste(key === "P", count, keys);
			case "J":
				return this.join([p, this.lines(Math.max(2, count))[1]], keys);
			case "~":
				if (end > start) this.recase([p, Math.min(end, this.chars(t).step(p, count))], "~", keys);
				return;
			case "u":
				return this.stepHistory(false, count);
			case ".":
				return this.repeat(count);
			case "v":
			case "V":
				this.anchor = p;
				this.mode = key === "v" ? "visual" : "vline";
				return this.tui.requestRender();
		}
		if (/^r.$/s.test(key)) {
			const chars = this.chars(t);
			if (chars.step(p, count - 1) < end) this.change(t.slice(0, p) + key[1]!.repeat(count) + t.slice(chars.step(p, count)), p + count - 1, keys);
		}
	}

	private visualKey(keys: string): "more" | void {
		const m = /^([1-9]\d*)?([\s\S]*)$/.exec(keys)!;
		const count = Number(m[1] ?? 1);
		const rest = m[2]!;
		if (!rest || UNFINISHED.test(rest)) return "more";
		const t = this.getText();
		if (/^[ia].$/.test(rest)) {
			const range = this.chars(t).object(this.pos, rest);
			if (!range) return;
			if (range[2]) this.mode = "vline";
			this.anchor = range[0];
			return this.place(range[1] - 1);
		}
		const target = this.chars(t).motion(this.pos, rest, count, Boolean(m[1]), this.goal, this.lastFind);
		if (target) return this.moveTo(target, rest);

		const range = this.selected();
		if (rest === "v" || rest === "V") {
			const mode = rest === "v" ? "visual" : "vline";
			this.mode = this.mode === mode ? "normal" : mode;
			return this.place(this.pos);
		}
		if (rest === "o") {
			const p = this.pos;
			this.place(this.anchor);
			this.anchor = p;
			return;
		}
		// The selection's actions; any other key leaves the selection as it is.
		if (!["y", "d", "x", "c", "s", "~", "u", "U", "J", "p"].includes(rest)) return;
		this.mode = "normal";
		if ("ydxcs".includes(rest)) return this.operate(rest === "x" ? "d" : rest === "s" ? "c" : rest, range, "");
		if ("~uU".includes(rest)) return this.recase(range, rest);
		if (rest === "J") return this.join(range);
		// p replaces the selection with the register.
		const { text, linewise } = this.register;
		const body = linewise && range[2] ? text.slice(0, -1) : text;
		this.change(t.slice(0, range[0]) + body + t.slice(range[1]), range[0] + Math.max(0, body.length - 1));
	}

	private visualRows() {
		const editor = this as any;
		return editor.getVisualLayout?.(editor.lastWidth).rows ?? editor.buildVisualLineMap?.(editor.lastWidth);
	}

	// Paint [from, to) onto the rendered rows. Rows between the borders are padding
	// plus one wrapped chunk of the text, styled however pi likes, so ranges are
	// placed by visible columns and painted around any escapes.
	private paintRange(lines: string[], width: number, [from, to, linewise]: Range, open: string, close?: string): void {
		const editor = this as any;
		const pad = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
		const text = this.getLines(), all = this.getText();
		const [start, end] = [toLineCol(all, from), toLineCol(all, to)];
		const rows = this.visualRows();
		if (!rows) return;
		for (let i = 0; i < editor.renderedVisibleLineCount; i++) {
			const { logicalLine, startCol, length } = rows[editor.scrollOffset + i];
			if (logicalLine < start.line || logicalLine > end.line) continue;
			const line = text[logicalLine]!;
			const a = Math.max(startCol, logicalLine === start.line ? start.col : 0);
			const b = Math.min(startCol + length, logicalLine === end.line ? end.col : line.length);
			// A selected newline still lights one cell, but not on unrelated wraps of its line.
			if (b <= a && !(a === line.length && b === a && (logicalLine < end.line || linewise || from === to))) continue;
			const x = pad + visibleWidth(line.slice(startCol, a));
			const y = b > a ? pad + visibleWidth(line.slice(startCol, b)) : x + 1;
			lines[i + 1] = paintColumns(lines[i + 1]!, x, y, open, close);
		}
	}

	// Keep the terminal's own cursor on (pi then stops drawing its fake one) and
	// shaped for the mode.
	private syncCursor(): void {
		const host = this.tui as any;
		if (host.getShowHardwareCursor?.() === false) host.setShowHardwareCursor?.(true);
		const shape = CURSOR_SHAPE[this.mode];
		if (shape !== cursorShape) {
			cursorShape = shape;
			(this.tui as any).terminal?.write?.(shape);
		}
	}

	// A filled block in the mode's colour: bold, with the colour as the background.
	private paintLabel(label: string): string {
		const theme = liveTheme();
		if (!theme) return label;
		return theme.fg(this.modeColor(theme) as any, `\x1b[1;3;7m${label}\x1b[22;23;27m`);
	}

	protected modeColor(theme: NonNullable<ReturnType<typeof liveTheme>>): string {
		const choices: readonly string[] = MODE_COLORS[this.shownMode()];
		const accent = theme.fg("accent", "x");
		return choices.find((c) => c === "accent" || theme.fg(c as any, "x") !== accent) ?? choices[choices.length - 1]!;
	}

	protected shownMode(): keyof typeof MODE_LABEL {
		if (this.heard) return "listening";
		if (this.reading?.jumping) return "search";
		return this.mode === "normal" && this.reading?.active ? "reading" : this.mode;
	}

	busy(): boolean {
		return this.mode !== "normal" || this.keys !== "" || !!this.reading?.active || !!this.reading?.jumping;
	}

	modeLabel(): string {
		return this.paintLabel(MODE_LABEL[this.shownMode()]);
	}

	shape(): void {
		if (hardwareCursor && this.focused) this.syncCursor();
	}

	startWriting(): void {
		if (this.mode !== "insert") this.insert("", false);
	}

	// The fullscreen renderer owns the transcript's scroll view; regular mode has none.
	// A visible reading cursor moves with the page, as in vim.
	protected scrollTranscript(pages: number, lines: number): void {
		const tui = this.tui as any;
		const view = tui.getPrimaryScrollView?.();
		if (!view) return;
		const delta = lines || pageRows(pages, view.viewportHeight);
		tui.scrollBy?.(delta);
		if (reader.active && !editing) this.afterScroll(false, pages);
	}

	// Pi processes mouse and native page events before the editor sees a key.
	afterScroll(wheel: boolean, pages: number): void {
		const found = transcript(this.tui);
		if (!found || !reader.cursor) return;
		const { rows, view } = found;
		const { scrollTop, viewportHeight } = view;
		const { row } = reader.cursor;
		if (wheel && (row < scrollTop || row >= scrollTop + viewportHeight || row >= rows.length)) {
			reader.clearCursor();
			this.tui.requestRender();
			return;
		}
		if (pages) reader.page(rows, pageRows(pages, viewportHeight));
		if (view.isFollowingEnd) view.scrollTo(scrollTop, { disableFollow: true });
	}

	// Start near the middle of the viewport. A jump also moves from there on its first keypress.
	private read(command: string, count = 1): boolean {
		const tui = this.tui as any;
		const found = transcript(tui);
		if (!found) return false;
		const { view, rows } = found;
		if (command === "c") {
			const note = notes.open(rows);
			if (note) openNote(note);
			return true;
		}
		if (command === "v" || command === "V" || command === "y") {
			if (command === "y") {
				const text = reader.text(rows, line => transcriptCode(view, line));
				if (text) tui.copyTextToClipboard?.(text);
			} else reader.visual(rows);
			tui.requestRender();
			return true;
		}
		const starting = !reader.active;
		if (starting) reader.start(rows, view.scrollTop, view.viewportHeight);
		if (!reader.active) return true;
		if (!(starting && "hjkl".includes(command)) && !reader.move(rows, command, count)) return false;

		// hjkl scroll only at the edges; a jump that lands outside the middle half
		// brings the lit text to the middle of the screen, like vim's zz.
		const row = reader.cursor!.row;
		const height = Math.max(1, view.viewportHeight);
		let top = view.scrollTop;
		if ("hjkl".includes(command)) {
			top = Math.max(0, row - height + 1 + READER_MARGIN, Math.min(top, row - READER_MARGIN));
		} else if (row < top + height / 4 || row >= top + (height * 3) / 4) {
			top = Math.max(0, row - Math.floor(height / 2));
		}
		// Hold the window even when the cursor starts in the middle and no scroll was needed.
		view.scrollTo(top, { disableFollow: true });
		tui.requestRender();
		return true;
	}

	handleInput(data: string): void {
		const startJump = this.mode === "normal" && !this.keys && !this.heard && !this.isShowingAutocomplete() && matchesKey(data, "f");
		if ((this.reading?.jumping || startJump) && this.reading?.jumpKey(data)) return this.tui.requestRender();
		const submit = matchesKey(data, "enter") || (this.reads && kit?.kb.matches(data, "app.message.followUp"));
		const submitting = this.reads && !this.keys && submit && !this.parentList && !this.isShowingAutocomplete();
		if (submitting) this.submitted = undefined;
		const batch = submitting ? notes.ready : [];
		const prompt = submitting && !/^\s*[/!]/.test(this.getText()) ? this.getText() : undefined;
		const typed = batch.length ? prompt : undefined;
		if (typed !== undefined) {
			const draft = this.getExpandedText();
			this.write(notes.compose(typed.trim(), batch));
			// Keep the actual notes: the text sent to Pi shortens quotes and flattens comment paragraphs.
			this.submitted = { prompt: this.getExpandedText().trim(), restore: () => { notes.reopen(batch); return draft; } };
		}
		this.handleKey(data, submit);
		if (typed !== undefined) {
			if (this.getText() === "") notes.markSent(batch);
			else { this.submitted = undefined; this.write(typed); }
		} else if (prompt?.trim() && !this.getText()) notes.markSent([]);
		if (this.reads) this.attachments.sync(this.getText());
		if (this.reading?.active && this.mode !== "normal") {
			this.reading.stop();
			this.tui.requestRender();
		}
	}

	private handleKey(data: string, submit: boolean): void {
		if (this.parentList && !this.isShowingAutocomplete()) {
			const kb = getKeybindings();
			const menuKeys = ["tui.input.tab", "tui.select.confirm", "app.message.followUp", "tui.select.up", "tui.select.down", "tui.select.pageUp", "tui.select.pageDown"] as const;
			if (submit || menuKeys.some(key => kb.matches(data, key))) return;
			this.parentList = undefined;
		}
		// Escape leaves insert or visual mode, drops a half-typed command, hides the
		// reading cursor, or passes through (aborts the agent, etc.).
		if (matchesKey(data, "escape")) {
			if (!this.keys && !this.reading?.active && !this.isShowingAutocomplete() && (this.mode === "normal" || this.mode === "insert") && this.takeBack?.()) {
				if (this.mode === "normal") this.insert("", false);
				return;
			}
			if (this.mode === "insert") {
				(this as any).cancelAutocomplete?.();
				return this.stopInsert();
			}
			if (this.mode !== "normal" || this.keys) {
				this.mode = "normal";
				this.keys = "";
				return this.place(this.pos);
			}
			if (this.reading?.active) {
				if (!this.reading.cancelSelection()) this.reading.stop();
				return this.tui.requestRender();
			}
			// Keep Escape available to abort a running turn, but don't trigger idle double-Escape.
			if (this.reads && notes.pending.length && !this.getText().trim() && this.idle?.()) return;
			return this.base(data);
		}

		if (this.reads && !this.keys && !this.reading?.active) {
			if (this.mode === "normal" && matchesKey(data, "!") && !this.getText()) this.insert("i");
			// A click or Escape can put the cursor on the shell prefix instead of after it.
			if (matchesKey(data, "backspace") && /^!{1,2}$/.test(this.getText())) {
				if (this.mode === "normal") return this.change(this.getText().slice(1), 0);
				if (this.mode === "insert" && !this.pos) this.place(1);
			}
		}
		if (this.mode === "insert") {
			this.base(data);
			if (submit) this.typing = undefined;
			else this.typing?.typed.push(data);
			if (!this.getText()) [this.undos, this.redos] = [[], []];
			return;
		}

		for (const [key, pages, lines] of SCROLLS) {
			if (!submit && matchesKey(data, key)) return this.scrollTranscript(pages, lines);
		}
		// Printable keys are commands; control keys (enter, arrows, ...) go to pi's editor.
		if (!submit && data.length === 1 && data.charCodeAt(0) >= 32) return this.feed(data);
		this.reading?.stop();
		if (!submit && matchesKey(data, "ctrl+r")) return this.stepHistory(true, 1);
		this.keys = "";
		if (this.mode !== "normal") this.mode = "normal";
		this.base(data);
		if (!this.getText()) [this.undos, this.redos] = [[], []];
	}

	private files?: ReturnType<typeof fileView>;
	private highlightPaths(rows: string[], width: number): void {
		const theme = liveTheme(), text = this.getLines();
		if (!this.files && (!theme || !text.some(line => line.includes("/")))) return;
		const editor = this as any;
		const layout = this.visualRows();
		if (!layout) return;
		const pad = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
		for (let i = 0; i < editor.renderedVisibleLineCount; i++) {
			const { logicalLine, startCol, length } = layout[editor.scrollOffset + i];
			rows[i + 1] = highlightSlashRow(theme, rows[i + 1]!, text[logicalLine]!, startCol, length, pad, this.files?.chips[logicalLine]);
		}
	}

	private listHeight(): number {
		return ((this as any).autocompleteMaxVisible ?? 5) + 1;
	}

	private shellEnd = 0;
	private configuredPadding = 0;
	override setPaddingX(padding: number): void {
		this.configuredPadding = padding;
		super.setPaddingX(padding);
	}

	// Use Pi's own padding so wrapping, selections and mouse clicks stay in text coordinates.
	private promptMark(row: string, shell: string): string {
		const theme = liveTheme();
		if (!shell) return (theme?.fg("text", "❯") ?? "❯") + row.slice(1);
		// Move one padding cell after the real ! or !!, keeping Pi's cursor around the character.
		let end = row.indexOf("!") + 1;
		if (!end) return row;
		if (shell === "!!") end = row.indexOf("!", end) + 1 || end;
		const cursor = renderFakeCursor("!");
		const at = row.indexOf(cursor);
		if (at >= 0 && at < end) end = Math.max(end, at + cursor.length);
		const mark = row.slice(1, end);
		this.shellEnd = visibleWidth(mark);
		return (theme?.fg("bashMode", mark) ?? mark) + " " + row.slice(end);
	}

	private statusHits: StatusHit[] = [];
	private statusRow = -1;

	private chipRows(): number {
		return this.reads && notes.pending.length && liveTheme() ? 1 : 0;
	}

	render(width: number): string[] {
		const theme = liveTheme();
		const edge = this.borderColor;
		const shell = this.reads ? this.getText().match(/^\s*(!{1,2})/)?.[1] ?? "" : "";
		if (this.reads) {
			// Pi needs at least two text cells to wrap a wide character.
			const pad = Math.max(this.configuredPadding, shell ? 1 : 2);
			super.setPaddingX(Math.min(pad, Math.max(0, Math.floor((width - 2) / 2))));
		}
		if (theme && this.reads) {
			if (shell && this.focused && !editing) this.borderColor = text => theme.fg("bashMode", text);
			else if (!this.focused || editing || (this.mode !== "insert" && !this.heard)) this.borderColor = text => theme.fg("borderMuted", text);
		}
		let lines: string[];
		try { lines = this.frame(width, shell); } finally { this.borderColor = edge; }
		const rows = this.chipRows() && theme ? [notes.chipLine(theme, width), ...lines] : lines;
		this.statusRow = rows.length - 1;
		return rows;
	}

	private frame(width: number, shell: string): string[] {
		const editor = this as any, state = editor.state;
		const fold = this.reads && !this.heard && !this.isShowingAutocomplete() && (this.mode === "insert" || this.mode === "normal");
		this.files = fold && state ? fileView(state, this.attachments) : undefined;
		let lines: string[];
		try {
			if (this.files) editor.state = this.files.state;
			lines = [...super.render(width)];
			this.highlightPaths(lines, width);
		} finally { editor.state = state; }
		if (hardwareCursor && this.focused) this.syncCursor();
		if (this.mode === "visual" || this.mode === "vline") this.paintRange(lines, width, this.selected(), "\x1b[7m");
		if (this.heard?.dim) {
			const end = this.heard.at + this.heard.text.length;
			this.paintRange(lines, width, [end - this.heard.dim, end], DIM, DIM_OFF);
		}
		this.shellEnd = 0;
		if (this.reads && width >= 6 && !editor.scrollOffset) lines[1] = this.promptMark(lines[1]!, shell);
		const list = (this as any).renderedAutocompleteHeight ?? 0;
		if (!list && !this.parentList) return lines;
		const choices = lines.splice(lines.length - list, list);
		if (!list && this.parentList) {
			const pad = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
			for (const row of this.parentList.render(Math.max(1, width - 2 * pad))) choices.push(truncateToWidth(" ".repeat(pad) + row, width, "", true));
		}
		const padding = Array.from({ length: Math.max(0, this.listHeight() - choices.length) }, () => " ".repeat(width));
		return [this.borderColor("─".repeat(width)), ...choices, ...padding, ...lines];
	}

	private clickPrompt(event: TuiMouseEvent) {
		if (event.y === 1 && event.x < this.shellEnd) event = { ...event, x: event.x + 1 };
		if (!this.files || event.type !== "click" || event.button !== "left" || this.files.source !== this.getText()) return super.handleMouse(event);
		const editor = this as any, state = editor.state;
		try {
			editor.state = { ...this.files.state };
			const hit = super.handleMouse(event);
			const { line, col } = this.getCursor();
			state.cursorLine = line;
			state.cursorCol = sourceColumn(this.files.chips[line], col);
			return hit;
		} finally { editor.state = state; }
	}

	handleMouse(event: TuiMouseEvent): ReturnType<CustomEditor["handleMouse"]> {
		if (event.type === "click" && event.button === "left" && event.y === this.statusRow) {
			const col = event.x - 2; // The status starts after “─ ”.
			const hit = this.statusHits.find(({ start, end }) => col >= start && col < end);
			if (hit) { hit.open(); return { handled: true }; }
		}
		const chips = this.chipRows();
		if (chips && event.y === 0) {
			if (event.type !== "click" || event.button !== "left") return undefined;
			const note = notes.chipAt(event.x);
			if (!note) return undefined;
			const view = transcript(this.tui)?.view;
			if (view) {
				const delta = notes.revealBy(note, view.scrollTop, view.viewportHeight);
				if (delta) view.scrollTo(view.scrollTop + delta, { disableFollow: true });
			}
			openNote(note);
			return { handled: true };
		}
		event = { ...event, y: event.y - chips };
		const list = (this as any).renderedAutocompleteHeight ?? 0;
		if (!list && !this.parentList) return this.clickPrompt(event);
		const editorRows = ((this as any).renderedVisibleLineCount ?? 0) + 2;
		const above = 1 + Math.max(list, this.listHeight());
		if (event.y >= above) return this.clickPrompt({ ...event, y: event.y - above });
		if (this.isShowingAutocomplete() && event.y >= 1 && event.y <= list) return super.handleMouse({ ...event, y: event.y - 1 + editorRows });
		return undefined;
	}

	copied = false;
	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		if (this.reads && reader.jump) {
			const hint = truncateToWidth(` ${reader.jump.hint} `, width, "");
			return super.renderTopBorder(width - visibleWidth(hint), hiddenLineCount) + (liveTheme()?.fg("accent", hint) ?? hint);
		}
		if (!this.copied || width <= COPIED_LABEL.length) return super.renderTopBorder(width, hiddenLineCount);
		return super.renderTopBorder(width - COPIED_LABEL.length, hiddenLineCount) + (liveTheme()?.fg("success", COPIED_LABEL) ?? COPIED_LABEL);
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		this.statusHits = [];
		const label = MODE_LABEL[this.shownMode()];
		const space = width - label.length;
		if (space < 0) return super.renderBottomBorder(width, hiddenLineCount);
		const mode = this.paintLabel(label);
		// A scroll hint takes precedence; let pi fit it to the space beside the label.
		const status: string | undefined = !hiddenLineCount && space > 4 ? (globalThis as any)[STATUS_LINE]?.(this.statusHits, this.borderColor) : undefined;
		if (!status) return super.renderBottomBorder(space, hiddenLineCount) + mode;
		const left = truncateToWidth(status, space - 4, "…");
		const shown = visibleWidth(left);
		if (visibleWidth(status) > space - 4) {
			for (const hit of this.statusHits) hit.end = Math.min(hit.end, shown - 1); // Exclude the ellipsis.
		}
		return `${this.borderColor("─")} ${left} ${this.borderColor("─".repeat(space - 3 - shown))}${mode}`;
	}
}

class NoteEditor extends ModalEditor {
	protected override reads = false;
	override reading: ReadTarget | undefined = undefined;
	height = 3;
	private readonly viewport = new DraftViewport();
	private note: Note;
	private done: (text?: string) => void;

	constructor(tui: TUI, theme: any, kb: any, note: Note, done: (text?: string) => void) {
		super(tui, theme, kb);
		this.note = note;
		this.done = done;
		this.onSubmit = (text: string) => this.done(text.trim());
		this.onEscape = () => this.done(this.getExpandedText().trim());
		if (note.text) this.setText(note.text);
		this.insert("", false);
	}

	handleInput(data: string): void {
		if (matchesKey(data, "ctrl+d")) return this.done();
		super.handleInput(data);
	}

	protected override base(data: string): void {
		const paste = draftPaste(data);
		if (paste !== undefined) return this.insertTextAtCursor(paste);
		super.base(data);
	}

	override handleMouse(event: TuiMouseEvent) {
		if (event.y < 1 || event.y >= this.height - 1) return undefined;
		return super.handleMouse({ ...event, x: event.x - 2, y: event.y + this.viewport.first });
	}

	render(width: number): string[] {
		const theme = liveTheme();
		const body = this.viewport.body(super.render(draftWidth(width)));
		if (!theme) return body;
		const edge = (text: string) => noteInk(theme, this.note.n, text);
		const label = chip(theme, this.note);
		const mode = this.shownMode();
		const word = theme.fg(this.modeColor(theme) as any, theme.bold(mode === "vline" ? "v-line" : mode));
		const rows = [
			`${edge("╭─ ")}${label}${edge(` ${"─".repeat(Math.max(0, width - 5 - visibleWidth(label)))}╮`)}`,
			...body.map((row) => `${edge("│")} ${row} ${edge("│")}`),
			`${edge(`╰${"─".repeat(Math.max(0, width - 5 - visibleWidth(word)))} `)}${word}${edge(" ─╯")}`,
		];
		this.height = rows.length;
		return rows;
	}
}

class ChatEditor extends ModalEditor {
	protected override reads = false;
	override reading: ReadTarget | undefined = undefined;

	protected override scrollTranscript(): void {}

	release(): void {
		(globalThis as any)[VOICE]?.release(this.hear);
	}

	readWith(target: ReadTarget): void {
		this.reading = target;
	}

	fresh(): ChatEditor {
		const next = new ChatEditor(this.tui, kit!.theme, kit!.kb);
		if (this.mode === "insert") next.startWriting();
		return next;
	}
}

function chatBox(tui: TUI): TypingBox | undefined {
	return kit && new ChatEditor(tui, kit.theme, kit.kb);
}

let kit: { tui: TUI; theme: any; kb: any } | undefined;
let editing: { note: Note; owner: Notes; editor: NoteEditor; options: OverlayOptions; handle: OverlayHandle } | undefined;

function openNote(note: Note, owner = notes): void {
	if (!kit || editing) return;
	const editor = new NoteEditor(kit.tui, kit.theme, kit.kb, note, closeNote);
	const options: OverlayOptions = { row: 0, col: 0, width: MAX_NOTE_WIDTH };
	editing = { note, owner, editor, options, handle: kit.tui.showOverlay(editor, options) };
}

function closeNote(text?: string): void {
	if (!editing) return;
	const { note, owner, handle, editor } = editing;
	editing = undefined;
	(globalThis as any)[VOICE]?.release(editor.hear);
	handle.hide();
	if (text) owner.save(note, text);
	else owner.drop(note);
	kit?.tui.requestRender();
}

function editingFor(owner: Notes): Editing | undefined {
	const open = editing;
	if (!open || open.owner !== owner) return undefined;
	return { note: open.note, height: open.editor.height, place: (place) => Object.assign(open.options, place) };
}

// Whether this session switched the terminal's cursor on; false leaves pi's drawn cursor alone.
let hardwareCursor = false;
let cursorShape = "";

function paintReader(screen: string[], found: Transcript | undefined): string[] {
	const theme = liveTheme();
	if ((!reader.active && !reader.jump && !notes.list.length) || !theme || !found?.box.rect) return screen;
	const { box, rows, view } = found;
	// Reserve the auto scrollbar's column for tags even between wheel events.
	const scrollbar = view.isScrollbarVisible || (view.scrollbar === "auto" && rows.length > box.rect.height);
	const frame = { rows, rect: box.rect, top: view.scrollTop, theme, scrollbar };
	let out = notes.highlight(screen, frame);
	if (reader.active && !editing) out = reader.paint(out, rows, box, view.scrollTop, theme, hardwareCursor);
	const hover = reader.active && reader.cursor && !editing ? notes.at(reader.cursor) : undefined;
	out = notes.decorate(out, frame, hover, editingFor(notes));
	if (reader.jump && view.getContentWidth) frame.rect = { ...box.rect, width: view.getContentWidth(box.rect.width) };
	return reader.paintJump(out, frame);
}

// Reading and search can pause auto-scroll even at the bottom. An empty label also clears Pi's click target.
const END_LABEL = Symbol.for("dotfiles.pi.end-label");
function hideJumpAtBottom(host: any): void {
	if (typeof host.scrollToEndIndicator !== "function") return;
	const label = host[END_LABEL] ??= host.scrollToEndIndicator.bind(host);
	host.scrollToEndIndicator = () => {
		const view = host.getPrimaryScrollView?.();
		return view && view.scrollTop + view.viewportHeight >= view.contentHeight ? "" : label();
	};
}

// pi titles the terminal "π - <session name> - <folder>" (Rex shows it as the
// window name); every title it writes loses the "π - ".
const TITLE_PATCHED = Symbol.for("dotfiles.pi.title-prefix");
function dropTitlePrefix(terminal: any): void {
	if (!terminal || terminal[TITLE_PATCHED] || typeof terminal.setTitle !== "function") return;
	const setTitle = terminal.setTitle.bind(terminal);
	terminal.setTitle = (title: string) => setTitle(String(title).replace(/^π - /, ""));
	terminal[TITLE_PATCHED] = true;
}

// Pi normally flashes copy success in the screen corner. Leave errors and other dialogs there.
function dockCopyFeedback(host: any, editor: ModalEditor): (() => void) | undefined {
	if (typeof host.flash !== "function") return;
	const original = host.flash;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const flash = (message: string, duration?: number) => {
		if (message !== "Copied!" || !editor.focused) return original.call(host, message, duration);
		clearTimeout(timer);
		editor.copied = true;
		host.requestRender();
		timer = setTimeout(() => { editor.copied = false; host.requestRender(); }, duration ?? 1000);
		timer.unref();
	};
	host.flash = flash;
	const copy = host.copyTextToClipboard?.bind(host);
	if (copy) (globalThis as any)[COPY_TRANSCRIPT] = copy;
	return () => {
		clearTimeout(timer);
		editor.copied = false;
		if (host.flash === flash) host.flash = original;
		if ((globalThis as any)[COPY_TRANSCRIPT] === copy) delete (globalThis as any)[COPY_TRANSCRIPT];
	};
}

// Pi records a user shell command before its submit handler resolves, or at agent_settled
// if a turn is running. Let Pi own execution, cancellation and the actual output in context.
function continueAfterShell(pi: ExtensionAPI) {
	let generation = 0;
	let pending: { from: string | null; commands: Set<string> } | undefined;
	const reset = () => { generation++; pending = undefined; };
	pi.on("session_tree", reset);
	pi.on("session_shutdown", reset);
	// Results saved during run setup are already in its first request.
	pi.on("agent_start", () => { pending = undefined; });
	pi.on("agent_settled", ({ aborted }, ctx) => aborted ? reset() : resume(ctx));

	function resume(ctx: ExtensionContext) {
		const batch = pending;
		pending = undefined;
		if (!batch || ctx.hasPendingMessages()) return;
		const branch = ctx.sessionManager.getBranch();
		const start = batch.from ? branch.findIndex(entry => entry.id === batch.from) + 1 : 0;
		if (batch.from && !start) return;
		const recorded = branch.slice(start).some(entry => {
			if (entry.type !== "message" || entry.message.role !== "bashExecution") return false;
			const result = entry.message;
			return !result.cancelled && !result.excludeFromContext && batch.commands.has(result.command);
		});
		if (recorded) pi.sendMessage({ customType: "shell-continue", display: false,
			content: "Continue the current task using the result of the shell command I just ran.",
		}, { triggerTurn: true });
	}

	return (editor: ModalEditor, ctx: ExtensionContext) => {
		const submit = editor.onSubmit;
		if (!submit) return;
		editor.onSubmit = async text => {
			const input = text.trim();
			if (!input.startsWith("!") || input.startsWith("!!") || input === "!") return submit(text);
			const current = generation, from = ctx.sessionManager.getLeafId();
			await submit(text);
			if (current !== generation) return;
			(pending ??= { from, commands: new Set<string>() }).commands.add(input.slice(1).trim());
			if (ctx.isIdle()) resume(ctx);
		};
	};
}

export default function (pi: ExtensionAPI) {
	let mainEditor: ModalEditor | undefined;
	const shell = continueAfterShell(pi);
	pi.events?.on(CHECK_DRAFTS, hold => {
		if (typeof hold === "function" && (editing || notes.pending.length)) hold();
	});
	const takeBack = takeBackOnEscape(pi, text => mainEditor?.captureDraft(text), () => !!notes.pending.length);
	(globalThis as any)[VIM_BOX] = chatBox;
	(globalThis as any)[NOTE_BOX] = { open: (owner: Notes, note: Note) => openNote(note, owner), editing: editingFor };
	let restore: (() => void) | undefined;
	let undock: (() => void) | undefined;
	let restoreInput: (() => void) | undefined;
	let unpaint: (() => void) | undefined;

	pi.on("session_start", (_event, ctx) => {
		closeNote();
		notes.clear();
		ctx.ui.setEditorComponent((tui, theme, kb) => {
			restoreInput ??= watchTranscriptInput((data, wheel) => {
				if (!reader.active || editing || !mainEditor?.focused) return;
				if (wheel) return mainEditor.afterScroll(true, 0);
				const kb = getKeybindings();
				if (kb.matches(data, "tui.altScreen.pageUp")) mainEditor.afterScroll(false, -1);
				else if (kb.matches(data, "tui.altScreen.pageDown")) mainEditor.afterScroll(false, 1);
				else if (kb.matches(data, "tui.altScreen.halfPageUp")) mainEditor.afterScroll(false, -0.5);
				else if (kb.matches(data, "tui.altScreen.halfPageDown")) mainEditor.afterScroll(false, 0.5);
			});
			kit = { tui: tui as TUI, theme, kb };
			const host = tui as any;
			if (typeof host.setShowHardwareCursor === "function" && typeof host.terminal?.write === "function") {
				host.setShowHardwareCursor(true);
				hardwareCursor = true;
				restore = () => host.terminal.write(CURSOR_SHAPE_RESET);
			}
			unpaint?.();
			const painting = onTranscriptPaint(host, "reader", paintReader);
			unpaint = painting.dispose;
			hideJumpAtBottom(host);
			dropTitlePrefix(host.terminal);
			// Draw pi's working indicator on the top border instead of on a row of its own.
			const editor = mainEditor = new ModalEditor(tui, theme, kb, { embedWorkingStatus: true });
			// Pi can swap the renderer behind the same TUI proxy, then invalidate the tree.
			const invalidate = editor.invalidate.bind(editor);
			editor.invalidate = () => {
				painting.invalidate();
				if (!host[END_LABEL]) hideJumpAtBottom(host);
				invalidate();
			};
			editor.cwd = ctx.cwd ?? process.cwd();
			undock?.();
			undock = dockCopyFeedback(host, editor);
			editor.takeBack = () => takeBack(ctx);
			editor.idle = () => ctx.isIdle?.() ?? true;
			(globalThis as any)[HEAR] = editor.hear;
			return editor;
		});
		// Pi assigns onSubmit after the editor factory returns.
		if (mainEditor) shell(mainEditor, ctx);
	});

	pi.on("session_shutdown", (event) => {
		clearFiles();
		unpaint?.();
		unpaint = undefined;
		restoreInput?.();
		restoreInput = undefined;
		undock?.();
		undock = undefined;
		reader.stop();
		closeNote();
		notes.clear();
		if (event.reason === "quit") restore?.();
		restore = undefined;
	});
}
