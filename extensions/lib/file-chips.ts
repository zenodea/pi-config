import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities } from "@earendil-works/pi-tui";

const image = /\.(?:avif|bmp|gif|ico|jpe?g|png|tiff?|webp)$/i;
const unquote = (s: string) => s.replace(/^(?:"([^"]*)"|'([^']*)')$/, "$1$2");
const absolute = (path: string) => path.length <= 4096 && /^\/(?!\/).+\/[^/]+$/.test(path) && !/\p{Cc}/u.test(path);

// Pi loads extensions separately. Share only the file spellings and destinations for this session.
const KEY = Symbol.for("pi-config.prompt-files");
const files: Map<string, string> = (globalThis as any)[KEY] ??= new Map();
export function clearFiles() { files.clear(); }

export function rememberFile(word: string, cwd: string): void {
	const path = unquote(word);
	if (!path || path.length > 4096 || path.endsWith("/") || /\p{Cc}/u.test(path)) return;
	files.set(word, resolve(cwd, path.startsWith("~/") ? homedir() + path.slice(1) : path));
}

// Only fold actual insertions. A spelling seen in another prompt (or even
// elsewhere in this prompt) isn't evidence that prose is an attachment.
export class DraftFiles {
	private source = "";
	private attached = new Map<number, string>();
	private added = new Map<number, string>();

	add(at: number, word: string) { this.added.set(at, word); }

	sync(text: string) {
		const old = this.source;
		if (old !== text && this.attached.size) {
			let left = 0, right = old.length;
			const delta = text.length - old.length;
			while (left < old.length && old[left] === text[left]) left++;
			while (right > left && old[right - 1] === text[right - 1 + delta]) right--;
			const kept = new Map<number, string>();
			for (const [at, word] of this.attached) {
				if (at + word.length <= left) kept.set(at, word);
				else if (at >= right) kept.set(at + delta, word);
			}
			this.attached = kept;
		}
		for (const [at, word] of this.added) if (text.startsWith(word, at)) this.attached.set(at, word);
		this.added.clear();
		this.source = text;
		return this.attached;
	}
}

/** A terminal drop is one quoted or bare path. Pi's clipboard can also insert a list of raw paths. */
export function filePaste(text: string, before: string, after: string, clipboard: boolean, files: DraftFiles, at: number): string | undefined {
	const words = text.trim().split("\n");
	if (!clipboard && (words.length !== 1 || text.trimStart() !== text || /[\r\n]/.test(text))) return;
	for (const word of words) {
		const path = unquote(word);
		if (!absolute(path)) return;
		if (path === word && /\s/.test(path) && (!clipboard || !existsSync(path))) return;
	}
	const prefix = /\S$/.test(before) && !/^\s/.test(text) ? " " : "";
	at += prefix.length + text.length - text.trimStart().length;
	for (const word of words) {
		rememberFile(word, "/");
		files.add(at, word);
		at += word.length + 1;
	}
	return prefix + text + (/^\S/.test(after) && !/\s$/.test(text) ? " " : "");
}

export type Chip = { start: number; label: string; url: string; original: string };
type State = { lines: string[]; cursorLine: number; cursorCol: number };

// Match whole paths outside code. Clipboard files can have spaces without quotes.
function replaceFiles(text: string, saved: boolean, show: (word: string, at: number) => string): string {
	const tokens = /```[^]*?```|`[^`\n]*`|(?<!\S)(?:"[^"\n]+"|'[^'\n]+'|\S+)(?!\S)/gu;
	let result = "", last = 0;
	for (let match; (match = tokens.exec(text));) {
		let word = match[0];
		if (word.startsWith("/")) {
			for (const known of files.keys()) {
				if (known.length <= word.length || !text.startsWith(known, match.index)) continue;
				const end = match.index + known.length;
				if (end === text.length || /\s/.test(text[end])) word = known;
			}
		}
		const path = unquote(word);
		if (!files.has(word) && !(saved && absolute(path) && extname(path))) continue;
		result += text.slice(last, match.index) + show(word, match.index);
		last = tokens.lastIndex = match.index + word.length;
	}
	return result + text.slice(last);
}

function chip(word: string, number: () => number) {
	const path = files.get(word) ?? unquote(word);
	const label = image.test(path) ? `[Image #${number()}]` : `[../${basename(path)}]`;
	return { original: word, label, url: pathToFileURL(path).href };
}

/** Keep the real paths in Pi's buffer, including for undo, history, external editors and submission. */
export function fileView(state: State, draft: DraftFiles) {
	const source = state.lines.join("\n");
	const attached = draft.sync(source);
	if (!attached.size) return;
	let offset = 0;
	if (/^\s*!/.test(source)) return;
	let number = 0, cursorCol = state.cursorCol;
	const chips: Chip[][] = [];
	const lines = state.lines.map((text, line) => {
		const row: Chip[] = [];
		chips.push(row);
		let delta = 0;
		const base = offset;
		offset += text.length + 1;
		return replaceFiles(text, false, (word, start) => {
			if (attached.get(base + start) !== word) return word;
			const file = chip(word, () => ++number);
			// Moving into the path opens it for ordinary character-by-character editing.
			if (line === state.cursorLine && state.cursorCol > start && state.cursorCol < start + word.length) return word;
			row.push({ start: start + delta, ...file });
			delta += file.label.length - word.length;
			if (line === state.cursorLine && state.cursorCol >= start + word.length) cursorCol = state.cursorCol + delta;
			return file.label;
		});
	});
	if (!chips.some(row => row.length)) return;
	return { source, state: { ...state, lines, cursorCol }, chips };
}

export function sourceColumn(row: Chip[], col: number): number {
	let offset = 0;
	for (const { start, label, original } of row) {
		if (col < start) break;
		if (col < start + label.length) return start + offset;
		offset += original.length - label.length;
	}
	return col + offset;
}

/** Reopened sessions have no completion data. Only infer clear absolute filenames there. */
export function messageFiles(text: string): string {
	let number = 0;
	return replaceFiles(text, true, word => {
		const { label, url } = chip(word, () => ++number);
		// Keep Markdown punctuation in a filename literal, including unmatched brackets.
		const ticks = "`".repeat(1 + Math.max(0, ...Array.from(label.matchAll(/`+/g), m => m[0].length)));
		const shown = /[\[\]`*~_<>\\]/.test(label.slice(1, -1)) ? ticks + label + ticks : label;
		return getCapabilities().hyperlinks ? `[${shown}](<${url}>)` : shown;
	});
}
