import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type Focusable, fuzzyFilter, getCapabilities, getOsc8LinkAtColumn, getPngDimensions, hyperlink, Image, Input, Markdown, matchesKey, stripTerminalSequences, truncateToWidth, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Definition, explain, type Lesson, normalize } from "./lib/vocab-lesson.ts";
import { clipPicture } from "./lib/message-body.ts";
import { liveTheme } from "./lib/live.ts";
import { OPEN_VOCAB, shortcut } from "./lib/shortcuts.ts";

const FILE = join(getAgentDir(), "vocab.json");
const SHORTCUT = shortcut("vocab", "alt+w");
const WIDTH = 48;
const WIDE = 84;
const EXPLAIN = " ↵ More ";
const LIST_ROWS = 6;
const MEANING_ROWS = 4;
const BLOCK = /\s*<!--\s*vocab\b([\s\S]*?)(?:-->|$)/g;
const CHAT_MARK = "•";
const ORIGINAL_INLINE = Symbol.for("dotfiles.pi.vocab.inline");
const ORIGINAL_TOKEN = Symbol.for("dotfiles.pi.vocab.token");
const ORIGINAL_RENDER = Symbol.for("dotfiles.pi.vocab.original");
const ORIGINAL_MOUSE = Symbol.for("dotfiles.pi.vocab.mouse");
const TAGGED = /\x1b\]8;;pi-vocab:(\d+)\x1b\\([\s\S]*?)\x1b\]8;;\x1b\\/g;

const PROMPT = `Define only specialized jargon the user may not know and needs to understand the reply, such as mutex or idempotency.
Skip everyday words, basic technical terms, and names that are just labels for projects, products, or games (like Tetris). When in doubt, leave it out.
Definitions are saved across unrelated chats. Use context only to choose the right meaning. Define the general concept in plain language, not its role in a particular product, project, conversation, or user setup. If the term is ambiguous, prefer a specific phrase from the reply (like “API gateway”). Skip terms that have only a local meaning.
Example: gateway | A system that passes information between networks or services.
Write each selected term in **bold** the first time it appears and list it in one hidden block at the end of the reply:

<!-- vocab
term | standalone definition, at most 15 words, no jargon
-->

At most 5 terms per reply; omit the block if no term qualifies. Skip terms that are already bold earlier in this conversation. The user cannot see the block, so never mention it.`;

type Entries = Record<string, string>;
let snapshot: { raw: string; entries: Entries } | undefined;
let indexed: Entries | undefined, linkSource: string | undefined;
let byReply = new WeakMap<object, string[]>();
let definitions = new Map<string, Definition>();
let lessonLinks: Record<string, Entries> = {};
const frames = new WeakMap<Markdown, { raw: string[]; tagged: string[]; shown: string[] }>();
let openAt: ((term: string) => void) | undefined;

interface Keys {
	matches(data: string, keybinding: "tui.select.up" | "tui.select.down"): boolean;
}

function load(): Entries | undefined {
	let raw: string;
	try {
		raw = readFileSync(FILE, "utf8");
	} catch {
		return {};
	}
	if (snapshot?.raw === raw) return snapshot.entries;
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		snapshot = { raw, entries: parsed };
		return parsed;
	} catch {
		return undefined;
	}
}

// Walk whole words and punctuation. Most starts fail after one lookup, without
// compiling every phrase in the dictionary on the first paragraph.
const token = /[\p{L}\p{M}\p{N}_]+|\s+|\S/gu;
const key = (part: string) => /^\s/.test(part) ? " " : part.toLowerCase().toUpperCase();
interface Prefix { more?: Map<string, Prefix>; terms?: string[]; pattern?: RegExp }

function accepts(node: Prefix, candidate: string): boolean {
	if (!node.terms) return false;
	if (node.terms.includes(candidate)) return true;
	// /iu is authoritative: SS and ß share a lookup key but aren't interchangeable.
	if (!node.pattern) {
		const choices = node.terms.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
		node.pattern = new RegExp(`^(?:${choices.join("|")})$`, "iu");
	}
	return node.pattern.test(candidate);
}

export function indexTerms(terms: string[]) {
	const names: string[] = [], heads: string[] = [];
	const known = new Map<string, number>();
	const root: Prefix = {};
	function add(term: string) {
		if (!term || known.has(term)) return;
		const parts = term.match(token)!;
		known.set(term, names.length);
		names.push(term);
		heads.push(key(parts[0]!));
		let node = root;
		for (const part of parts) {
			const children: Map<string, Prefix> = node.more ??= new Map();
			const k = key(part);
			if (!children.has(k)) children.set(k, {});
			node = children.get(k)!;
		}
		(node.terms ??= []).push(term);
		node.pattern = undefined;
	}
	terms.forEach(add);
	const next = new RegExp(token.source, "uy");
	const word = /[\p{L}\p{M}\p{N}_]/uy;
	function* matches(text: string, seen?: Set<string>) {
		let end = 0;
		for (const start of text.matchAll(/(?<![\p{L}\p{M}\p{N}_])(?:[\p{L}\p{M}\p{N}_]+|\S)/gu)) {
			if (start.index < end) continue;
			const head = key(start[0]);
			seen?.add(head);
			let node = root.more?.get(head);
			let at = start.index + start[0].length, best = 0;
			while (node) {
				word.lastIndex = at;
				if (node.terms && !word.test(text) && accepts(node, text.slice(start.index, at).replace(/\s+/g, " "))) best = at;
				if (!node.more || at === text.length) break;
				next.lastIndex = at;
				node = node.more.get(key(next.exec(text)![0]));
				at = next.lastIndex;
			}
			if (!best) continue;
			end = best;
			start[0] = text.slice(start.index, end);
			yield start;
		}
	}
	return { names, known, heads, add, get mentions() { return names.length ? matches : undefined; } };
}

let vocabulary = indexTerms([]);
let drawn = new WeakMap<Markdown, { count: number; starts: Set<string> }>();

function know(entries: Entries): void {
	let links = "";
	try { links = readFileSync(join(getAgentDir(), "vocab-links.json"), "utf8"); } catch { /* Optional offline library. */ }
	if (entries === indexed && links === linkSource) return;
	indexed = entries;
	linkSource = links;
	byReply = new WeakMap();
	const previous = definitions;
	definitions = new Map(Object.entries(entries).map(pair => [normalize(pair[0]), pair]));
	lessonLinks = {};
	try {
		// Only a real entry can be the destination of a link.
		const { aliases, lessons } = JSON.parse(links || "{}");
		for (const [label, target] of Object.entries(aliases ?? {})) {
			if (typeof target !== "string" || !Object.hasOwn(entries, target)) continue;
			const name = normalize(label);
			if (name && !definitions.has(name)) definitions.set(name, [target, entries[target]!]);
		}
		if (lessons && typeof lessons === "object") lessonLinks = lessons;
	} catch { /* The personal dictionary also works on its own. */ }
	// Append to keep IDs stable. A removed or retargeted label changes which links are duplicates.
	if (!vocabulary.names.length || vocabulary.names.some(name => previous.get(name)?.[0] !== definitions.get(name)?.[0])) {
		vocabulary = indexTerms([...definitions.keys()]);
		drawn = new WeakMap();
	} else {
		for (const term of definitions.keys()) vocabulary.add(term);
	}
}

// Only index the phrases on this page. A local meaning (e.g. a graph node) can override a general one.
function references(subject: string, text: string, suggestions: Definition[] = []) {
	const source = normalize(subject), related = new Map<string, Definition>();
	for (const pair of suggestions) {
		const label = normalize(pair[0]);
		if (label) related.set(label, definitions.get(label) ?? pair);
	}
	for (const match of vocabulary.mentions?.(text) ?? []) {
		const label = normalize(match[0]);
		const pair = definitions.get(label);
		if (pair) related.set(label, pair);
	}
	for (const [label, target] of Object.entries(lessonLinks[source] ?? {})) {
		const pair = typeof target === "string" && definitions.get(normalize(target));
		if (pair && normalize(label)) related.set(normalize(label), pair);
	}
	for (const [label, [target]] of related) if (normalize(target) === source) related.delete(label);
	const index = indexTerms([...related.keys()]);
	return { index, links: index.names.map(name => related.get(name)!) };
}

function squiggle(word: string): string {
	if (!word) return ""; // Wrapping can drop the space between two differently styled words.
	const accent = liveTheme()?.getFgAnsi("accent").match(/\[38;([25]);([0-9;]+)m/);
	const colour = accent ? `\x1b[58:${accent[1]}:${accent[1] === "2" ? ":" : ""}${accent[2]!.replaceAll(";", ":")}m` : "";
	return `\x1b[4:3m${colour}${word}\x1b[59m\x1b[24m`;
}

interface Inline { type: string; text?: string; tokens?: Inline[] }

// Match across emphasis, but never inside or across code, links, or other non-prose tokens.
// Pi reuses the parsed tokens as a reply streams, so decorate copies only.
function prose(tokens: Inline[], preserveEscapes: boolean, starts?: Set<string>): Inline[] {
	const runs: { text: string }[] = [];
	const bold = new Map<number, number>();
	let length = 0;
	function copy(node: Inline): Inline {
		if (node.tokens?.length && ["text", "paragraph", "strong", "em"].includes(node.type)) {
			const start = length;
			const children = node.tokens.map(copy);
			if (node.type === "strong") bold.set(start, length);
			return { ...node, tokens: children };
		}
		if ((node.type === "text" || (node.type === "escape" && !preserveEscapes)) && node.text) {
			const leaf = { ...node, text: node.text };
			runs.push(leaf);
			length += leaf.text.length;
			return leaf;
		}
		runs.push({ text: "\0" }); // Boundary in the search text only.
		length++;
		return node;
	}
	const result = tokens.map(copy);
	tagRuns(runs, vocabulary, { bold, starts });
	return result;
}

// Pi carries temporary click targets across soft wraps. The dictionary itself keeps all
// its cross-references; in chat, link a definition just once per paragraph or list item.
function tagRuns(runs: { text: string }[], { known, mentions }: typeof vocabulary, chat?: { bold: Map<number, number>; starts?: Set<string> }): void {
	if (!mentions) return;
	const plain = runs.map(run => run.text).join("");
	if (plain.includes("\x1b")) return; // Don't rewrite embedded terminal control sequences.
	const linked = new Set<string>();
	const matches = [...mentions(plain, chat?.starts)].filter(match => {
		if (!chat) return true;
		const name = normalize(match[0]);
		if (!name.includes(" ") && chat.bold.get(match.index) !== match.index + match[0].length) return false;
		const term = definitions.get(name)?.[0];
		if (!term || linked.has(term)) return false;
		linked.add(term);
		return true;
	});
	let start = 0, i = 0;
	for (const run of runs) {
		if (i === matches.length) break;
		const end = start + run.text.length;
		let at = start, out = "";
		while (i < matches.length && matches[i]!.index < end) {
			const match = matches[i]!, from = Math.max(start, match.index), to = Math.min(end, match.index + match[0].length);
			const part = run.text.slice(from - start, to - start);
			const id = known.get(normalize(match[0]));
			out += run.text.slice(at - start, from - start);
			out += part.replace(/.+/g, phrase => id === undefined ? phrase : hyperlink(phrase, `pi-vocab:${id}`));
			at = to;
			if (to < match.index + match[0].length) break;
			i++;
		}
		run.text = out + run.text.slice(at - start);
		start = end;
	}
}

function tagMentions(text: string, index: typeof vocabulary): string {
	const run = { text };
	tagRuns([run], index);
	return run.text;
}

// When a phrase fills the line and the next word is wider than a line, Pi can emit
// a padding-only row containing just the reopened and immediately closed link.
function hasContent(line: string): boolean {
	return !/\x1b\]8;;pi-vocab:\d+\x1b\\\x1b\]8;;\x1b\\/.test(line) || !!stripTerminalSequences(line).trim();
}

function underlineKnownTerms(): void {
	const prototype = Markdown?.prototype as any;
	if (typeof prototype?.renderInlineTokens !== "function" || typeof prototype.renderToken !== "function") return;
	const inline = prototype[ORIGINAL_INLINE] ??= prototype.renderInlineTokens;
	const token = prototype[ORIGINAL_TOKEN] ??= prototype.renderToken;
	const render = prototype[ORIGINAL_RENDER] ??= prototype.render;
	let depth = 0, collecting: Set<string> | undefined;
	prototype.renderInlineTokens = function (tokens: Inline[], ...args: unknown[]) {
		depth++;
		try {
			return inline.call(this, depth === 1 && vocabulary.mentions ? prose(tokens, this.options?.preserveBackslashEscapes, collecting) : tokens, ...args);
		} finally { depth--; }
	};
	prototype.renderToken = function (node: { type: string }, ...args: unknown[]) {
		// Headings already have their own emphasis and, at level one, an underline.
		if (node.type !== "heading") return token.call(this, node, ...args);
		depth++;
		try { return token.call(this, node, ...args); } finally { depth--; }
	};
	prototype.render = function (this: Markdown, width: number): string[] {
		// Pi reuses completed blocks as a message streams. Keep their possible phrase
		// starts too, and only invalidate if a new phrase could occur in this component.
		let state = drawn.get(this);
		if (state) {
			for (let i = state.count; i < vocabulary.heads.length; i++) {
				if (state.starts.has(vocabulary.heads[i]!)) { state = undefined; break; }
			}
		}
		if (!state) {
			this.invalidate();
			state = { count: 0, starts: new Set() };
			drawn.set(this, state);
		}
		state.count = vocabulary.heads.length;
		const outer = collecting;
		collecting = state.starts;
		let raw: string[];
		try { raw = render.call(this, width); } finally { collecting = outer; }
		if (!vocabulary.mentions) return raw;
		const prior = frames.get(this);
		if (prior?.raw === raw) return prior.shown;
		const tagged = raw.filter(hasContent);
		const shown = tagged.map(line => line.replace(TAGGED, (_all, _id, word) => squiggle(word)));
		frames.set(this, { raw, tagged, shown });
		return shown;
	};
}

function openOnClick(): void {
	const prototype = Markdown?.prototype as any;
	if (typeof prototype?.render !== "function") return;
	if (!Object.hasOwn(prototype, ORIGINAL_MOUSE)) prototype[ORIGINAL_MOUSE] = prototype.handleMouse;
	const handleMouse: ((event: unknown) => unknown) | undefined = prototype[ORIGINAL_MOUSE];
	prototype.handleMouse = function (this: any, event: { type?: string; button?: string; x: number; y: number; width: number }) {
		const earlier = handleMouse?.call(this, event);
		if (earlier || event.type !== "click" || event.button !== "left" || !openAt || vocabulary.known.size === 0) return earlier;
		this.render(event.width);
		const link = getOsc8LinkAtColumn(frames.get(this)?.tagged[event.y] ?? "", event.x);
		const id = link && /^pi-vocab:(\d+)$/.exec(link);
		const name = id ? vocabulary.names[Number(id[1])] : undefined;
		const term = name && definitions.get(name)?.[0];
		if (!term) return undefined;
		openAt(normalize(term));
		return { handled: true };
	};
}

function save(entries: Entries): void {
	const draft = `${FILE}.${process.pid}.tmp`;
	try {
		const raw = `${JSON.stringify(entries, null, 1)}\n`;
		writeFileSync(draft, raw);
		renameSync(draft, FILE);
		snapshot = { raw, entries };
	} catch {}
}

function extract(text: string): { text: string; found: Definition[] } {
	const found: Definition[] = [];
	const rest = text.replace(BLOCK, (_block, body: string) => {
		for (const line of body.split("\n")) {
			const cut = line.indexOf("|");
			if (cut < 1) continue;
			const term = line.slice(0, cut).replace(/[*`]/g, "").trim();
			const meaning = line.slice(cut + 1).trim();
			if (term && meaning && term.length <= 60) found.push([term, meaning.slice(0, 240)]);
		}
		return "";
	});
	return { text: rest, found };
}

function remember(found: Definition[]): void {
	const entries = load();
	if (!entries) return;
	const stored = new Set(Object.keys(entries).map(normalize));
	let added: Entries | undefined;
	for (const [term, meaning] of found) {
		const lower = normalize(term);
		if (stored.has(lower) || definitions.has(lower)) continue;
		(added ??= { ...entries })[term] = meaning;
		stored.add(lower);
	}
	if (added) save(added);
	know(added ?? entries);
}

function usedInChat(ctx: ExtensionContext): string[] {
	const { mentions } = vocabulary;
	if (!mentions) return [];
	const perReply: string[][] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const cached = byReply.get(entry);
		if (cached) { perReply.push(cached); continue; }
		const used: string[] = [];
		for (const part of entry.message.content) {
			if (part.type !== "text") continue;
			for (const match of mentions(part.text)) {
				const term = definitions.get(normalize(match[0]))?.[0];
				if (term) used.push(term);
			}
		}
		byReply.set(entry, used);
		perReply.push(used);
	}
	return [...new Set(perReply.reverse().flat())];
}

function newestFirst(entries: Entries, chat: string[]): string[] {
	const taken = new Set(chat);
	return [...chat, ...Object.keys(entries).reverse().filter((term) => !taken.has(term))];
}

interface Screen { requestRender(): void; terminal?: { rows: number } }
interface Page {
	subject: Definition;
	scroll: number;
	focus?: number;
	error?: string;
	content?: ReturnType<typeof references> & { lesson: Lesson; image?: Image; height: number };
}

class Dictionary implements Component, Focusable {
	private readonly ctx: ExtensionContext;
	private readonly tui: Screen;
	private readonly theme: Theme;
	private readonly keys: Keys;
	private entries: Entries;
	private readonly terms: string[];
	private readonly chat: Set<string>;
	private readonly close: () => void;
	private readonly input = new Input({ prompt: "> " });
	private shown: string[];
	private at = 0;
	private top = 0;
	private listRows = LIST_ROWS;
	private button = -1;
	private readonly pages: Page[] = [];
	private readonly positions = new Map<number, number>();
	private visible: string[] = [];
	private preview?: { term: string; links: Definition[]; focus?: number };
	private disposed = false;

	constructor(ctx: ExtensionContext, tui: Screen, theme: Theme, keys: Keys, entries: Entries, chat: string[], selected: string | undefined, close: () => void) {
		this.ctx = ctx;
		this.tui = tui;
		this.theme = theme;
		this.keys = keys;
		this.entries = entries;
		this.terms = newestFirst(entries, chat);
		this.chat = new Set(chat);
		this.close = close;
		this.shown = this.terms;
		if (selected) this.select(selected);
	}

	get width(): number { return this.pages.length ? WIDE : WIDTH; }

	select(wanted: string): void {
		this.pages.length = 0;
		this.preview = undefined;
		this.input.setValue("");
		this.shown = this.terms;
		this.at = Math.max(0, this.terms.findIndex((term) => normalize(term) === wanted));
		this.tui.requestRender();
	}

	get focused(): boolean {
		return this.input.focused;
	}

	set focused(value: boolean) {
		this.input.focused = value;
	}

	private filter(): void {
		const query = this.input.getValue().trim();
		this.at = 0;
		if (!query) {
			this.shown = this.terms;
			return;
		}
		const byName = fuzzyFilter(this.terms, query, (term) => term);
		const exact = definitions.get(normalize(query))?.[0];
		if (exact && Object.hasOwn(this.entries, exact)) {
			const at = byName.indexOf(exact);
			if (at !== -1) byName.splice(at, 1);
			byName.unshift(exact);
		}
		const named = new Set(byName);
		const needle = query.toLowerCase();
		const byMeaning = this.terms.filter((term) => !named.has(term) && this.entries[term]!.toLowerCase().includes(needle));
		this.shown = [...byName, ...byMeaning];
	}

	private move(by: number): void {
		this.at = Math.max(0, Math.min(this.shown.length - 1, this.at + by));
	}

	private async visit(subject: Definition): Promise<void> {
		const page: Page = { subject, scroll: 0 };
		this.pages.push(page);
		this.visible = [];
		this.positions.clear();
		this.tui.requestRender();
		try {
			const lesson = await explain(this.ctx, this.theme, subject);
			if (this.disposed || !this.pages.includes(page)) return;
			const prose = [lesson.what, lesson.why, lesson.how, lesson.example, lesson.figure?.alt, lesson.figure?.caption];
			const related = references(subject[0], prose.join("\n"), lesson.terms);
			const image = lesson.png ? new Image(lesson.png, "image/png", { fallbackColor: s => s }, { maxWidthCells: WIDE }) : undefined;
			page.content = { lesson, ...related, image, height: lesson.png ? getPngDimensions(lesson.png)?.heightPx ?? 0 : 0 };
		} catch {
			if (this.disposed || !this.pages.includes(page)) return;
			page.error = this.ctx.model ? "Couldn’t load an explanation. Press Enter to retry." : "Choose a model to generate an explanation.";
		}
		if (!this.disposed && this.pages.at(-1) === page) this.tui.requestRender();
	}

	private follow(id: number): void {
		const page = this.pages.at(-1);
		const pair = (page ? page.content : this.preview)?.links[id];
		if (!pair) return;
		if (!Object.hasOwn(this.entries, pair[0])) {
			remember([pair]);
			this.entries = { ...this.entries, [pair[0]]: pair[1] };
			this.terms.push(pair[0]);
		}
		void this.visit(pair);
	}

	private enter(more = false): void {
		const page = this.pages.at(-1);
		if (!page) {
			const term = this.shown[this.at];
			if (!more && this.preview?.term === term && this.preview?.focus !== undefined) this.follow(this.preview.focus);
			else if (term) void this.visit([term, this.entries[term]!]);
		} else if (page.error) {
			this.pages.pop();
			void this.visit(page.subject);
		} else if (page.focus !== undefined) this.follow(page.focus);
	}

	private scroll(by: number): void {
		const page = this.pages.at(-1);
		if (!page) return this.move(by);
		page.focus = undefined;
		page.scroll = Math.max(0, page.scroll + by);
	}

	handleMouse(event: TuiMouseEvent) {
		const page = this.pages.at(-1);
		const { x, y } = event;
		if (event.type === "wheel") this.scroll(event.wheelDelta ?? 0);
		else if (event.type !== "click" || event.button !== "left") return undefined;
		else if (page && y === 0 && x >= event.width - 12) this.pages.pop();
		else if (page?.error && y === this.visible.length + 1) this.enter();
		else if (!page && y === this.button && x >= 2 && x < 2 + visibleWidth(EXPLAIN)) this.enter(true);
		else if (!page && y >= 3 && y < 3 + this.listRows && this.shown[this.top + y - 3]) this.at = this.top + y - 3;
		else {
			const first = page ? 1 : this.button - this.visible.length;
			const link = getOsc8LinkAtColumn(this.visible[y - first] ?? "", x - 2);
			if (link?.startsWith("pi-vocab:")) this.follow(Number(link.slice(9)));
		}
		this.tui.requestRender();
		return { handled: true };
	}

	handleInput(data: string): void {
		const page = this.pages.at(-1);
		if (matchesKey(data, "ctrl+c") || (SHORTCUT !== undefined && matchesKey(data, SHORTCUT))) return this.close();
		if (matchesKey(data, "escape")) {
			if (!page) return this.close();
			this.pages.pop();
		} else if (matchesKey(data, "enter")) this.enter();
		else if (this.positions.size && (matchesKey(data, "tab") || matchesKey(data, "shift+tab"))) {
			const view = page ?? this.preview;
			if (!view) return;
			const ids = [...this.positions.keys()];
			if (matchesKey(data, "shift+tab")) ids.reverse();
			view.focus = ids[(ids.indexOf(view.focus ?? -1) + 1) % ids.length]!;
			const y = this.positions.get(view.focus)!;
			if (page && (y < page.scroll || y >= page.scroll + this.visible.length)) page.scroll = Math.max(0, y - 2);
		} else if (page) {
			const step = Math.max(1, this.visible.length - 1);
			if (matchesKey(data, "up") || matchesKey(data, "ctrl+k") || data === "k") this.scroll(-1);
			else if (matchesKey(data, "down") || matchesKey(data, "ctrl+j") || data === "j") this.scroll(1);
			else if (matchesKey(data, "pageUp")) this.scroll(-step);
			else if (matchesKey(data, "pageDown") || data === " ") this.scroll(step);
			else if (matchesKey(data, "home")) this.scroll(-Infinity);
			else if (matchesKey(data, "end")) this.scroll(Infinity);
		} else if (matchesKey(data, "ctrl+k") || this.keys.matches(data, "tui.select.up")) this.move(-1);
		else if (matchesKey(data, "ctrl+j") || this.keys.matches(data, "tui.select.down")) this.move(1);
		else if (matchesKey(data, "ctrl+h")) this.move(-this.listRows);
		else if (matchesKey(data, "ctrl+l")) this.move(this.listRows);
		else {
			const before = this.input.getValue();
			this.input.handleInput(data);
			if (this.input.getValue() !== before) this.filter();
		}
		this.tui.requestRender();
	}

	private locateLinks(lines: string[]): void {
		this.positions.clear();
		lines.forEach((line, y) => {
			for (const match of line.matchAll(TAGGED)) if (match[2] && !this.positions.has(+match[1])) this.positions.set(+match[1], y);
		});
	}

	private linkedRows(row: (text: string) => string, focus?: number): string[] {
		return this.visible.map(line => row(line.replace(TAGGED, (_all, id, word) => +id === focus ? this.theme.inverse(word) : squiggle(word))));
	}

	private detail(page: Page, inner: number, row: (text?: string) => string, edge: (text: string) => string): string[] {
		const { theme } = this;
		const room = Math.max(1, Math.min(30, (this.tui.terminal?.rows ?? 26) - 5));
		const title = truncateToWidth(page.subject[0], inner - 12, "…");
		const head = edge("╭─ ") + theme.fg("accent", theme.bold(title)) + edge(` ${"─".repeat(inner - 12 - visibleWidth(title))} `) + theme.fg("muted", "Esc Back") + edge(" ─╮");
		const body: string[] = [];
		const content = page.content;
		let picture: { start: number; rows: number; height: number } | undefined;
		if (content) {
			const { lesson, index, image } = content;
			const prose = (text: string) => body.push(...wrapTextWithAnsi(tagMentions(text, index), inner).filter(hasContent));
			prose(lesson.what);
			for (const [label, text] of [["Why it matters", lesson.why], ["How it works", lesson.how], ["Example", lesson.example]]) {
				body.push("", theme.fg("accent", theme.bold(label)));
				prose(text);
			}
			if (lesson.figure) {
				body.push("");
				if (image && getCapabilities().images === "kitty" && inner >= 44) {
					const lines = image.render(inner);
					picture = { start: body.length, rows: lines.length, height: content.height };
					body.push(...lines);
				} else if (lesson.figure.alt) prose(lesson.figure.alt);
				if (lesson.figure.caption) prose(lesson.figure.caption);
			}
			if (lesson.unsaved) body.push("", ...wrapTextWithAnsi(theme.fg("warning", "Couldn't save this explanation to disk."), inner));
		} else {
			body.push(...wrapTextWithAnsi(page.subject[1], inner), "", ...wrapTextWithAnsi(theme.fg(page.error ? "warning" : "muted", page.error ?? "Preparing explanation…"), inner));
		}
		this.locateLinks(body);
		// A longer phrase can win the inline match (e.g. CSS selector vs. CSS).
		// Keep otherwise unreachable terms available without splitting the phrase.
		if (content) {
			const extra = content.lesson.terms.flatMap(([word]) => {
				const id = content.index.known.get(normalize(word));
				return id !== undefined && !this.positions.has(id) ? [hyperlink(word, `pi-vocab:${id}`)] : [];
			});
			if (extra.length) {
				body.push("", ...wrapTextWithAnsi(theme.fg("muted", "Related: ") + extra.join(" · "), inner).filter(hasContent));
				this.locateLinks(body);
			}
		}
		const max = Math.max(0, body.length - room);
		page.scroll = Math.min(page.scroll, max);
		this.visible = body.slice(page.scroll, page.scroll + room);
		if (picture) {
			const hidden = Math.max(0, page.scroll - picture.start);
			const at = Math.max(0, picture.start - page.scroll);
			const shown = Math.min(picture.rows - hidden, room - at);
			if (shown > 0 && shown < picture.rows) this.visible[at] = clipPicture(body[picture.start], picture, hidden, shown) ?? "";
		}
		const lines = this.linkedRows(row, page.focus);
		const status = max ? `${page.scroll + 1}–${page.scroll + lines.length}/${body.length}` : "";
		const hints = page.error ? "↵ Retry" : [max ? "↑↓ Scroll" : "", this.positions.size ? "Tab select · ↵ open" : ""].filter(Boolean).join("   ");
		const hint = truncateToWidth(hints, inner - status.length - 1, "…");
		const foot = hint + " ".repeat(inner - visibleWidth(hint) - status.length) + status;
		return [head, ...lines, row(theme.fg("muted", foot)), edge(`╰${"─".repeat(inner + 2)}╯`)];
	}

	render(width: number): string[] {
		const inner = Math.min(width, this.width) - 4;
		if (inner < 20) return [];
		const { theme, shown, at } = this;
		const edge = (text: string) => theme.fg("border", text);
		const row = (text = "") => {
			const fitted = truncateToWidth(text, inner);
			return `${edge("│")} ${fitted}${" ".repeat(Math.max(0, inner - visibleWidth(fitted)))} ${edge("│")}`;
		};

		const page = this.pages.at(-1);
		if (page) return this.detail(page, inner, row, edge);
		const title = edge("╭─ ") + theme.fg("accent", "Vocabulary") + edge(" ");
		const legend = inner >= 26 ? theme.fg("muted", ` ${CHAT_MARK} this chat `) : "";
		const lines = [
			title + edge("─".repeat(inner + 2 - visibleWidth(title + legend))) + legend + edge("─╮"),
			row(this.input.render(inner)[0] ?? ""),
			row(),
		];

		// Keep the action visible even in a short split pane.
		const room = Math.max(2, (this.tui.terminal?.rows ?? 24) - 8);
		this.listRows = Math.max(1, Math.min(LIST_ROWS, room - MEANING_ROWS));
		const top = this.top = Math.max(0, Math.min(at - Math.floor(this.listRows / 2), shown.length - this.listRows));
		for (let i = 0; i < this.listRows; i++) {
			const term = shown[top + i];
			if (term === undefined) {
				lines.push(row(i === 0 && shown.length === 0 ? theme.fg("muted", this.terms.length ? "no match" : "no terms yet") : ""));
				continue;
			}
			const mark = this.chat.has(term) ? theme.fg("muted", ` ${CHAT_MARK}`) : "";
			const name = truncateToWidth(term, inner - 4);
			lines.push(row(top + i === at ? `${theme.fg("accent", theme.bold(`▸ ${name}`))}${mark}` : `  ${name}${mark}`));
		}

		lines.push(row());
		const selected = shown[at];
		const meaning = selected === undefined ? "" : this.entries[selected]!;
		const { index, links } = references(selected ?? "", meaning);
		const focus = this.preview?.term === selected ? this.preview?.focus : undefined;
		this.preview = selected ? { term: selected, links, focus } : undefined;
		const wrapped = wrapTextWithAnsi(tagMentions(meaning, index), inner).filter(hasContent);
		this.visible = Array.from({ length: Math.min(MEANING_ROWS, room - this.listRows) }, (_, i) => wrapped[i] ?? "");
		this.locateLinks(this.visible);
		lines.push(...this.linkedRows(row, focus));

		this.button = lines.length;
		lines.push(row(selected ? theme.inverse(theme.fg("accent", EXPLAIN)) : ""));
		const count = ` ${shown.length ? at + 1 : 0}/${shown.length} `;
		lines.push(edge(`╰${"─".repeat(inner + 1 - count.length)}${count}─╯`));
		return lines;
	}

	invalidate(): void { for (const page of this.pages) page.content?.image?.invalidate(); }
	dispose(): void { this.disposed = true; }
}

export default function (pi: ExtensionAPI) {
	// A subagent reports to the main agent, not to me: its replies need no reshaping.
	if (process.env.PI_SUBAGENT) return;
	let open: Dictionary | undefined;
	let opening = false;
	know(load() ?? {});
	underlineKnownTerms();
	openOnClick();

	const show = async (ctx: ExtensionContext, selected?: string) => {
		if (ctx.mode !== "tui") return;
		if (open && selected) open.select(selected);
		if (open || opening) return;
		const entries = load();
		if (!entries) {
			ctx.ui.notify(`${FILE} is not valid JSON`, "error");
			return;
		}
		know(entries);
		opening = true;
		try {
			await ctx.ui.custom<void>(
				(tui, theme, keys, done) => (open = new Dictionary(ctx, tui, theme, keys, entries, usedInChat(ctx), selected, done)),
				{ overlay: true, overlayOptions: { anchor: "top-right", get width() { return open?.width ?? WIDTH; }, maxHeight: "100%", margin: 1 } },
			);
		} finally {
			open = undefined;
			opening = false;
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		openAt = (term) => void show(ctx, term);
		pi.events.on(OPEN_VOCAB, () => show(ctx));
	});

	if (SHORTCUT) pi.registerShortcut(SHORTCUT, { description: "Open or close the vocab dictionary", handler: async (ctx) => show(ctx) });
	pi.registerCommand("vocab", {
		description: "Open the vocab dictionary",
		handler: async (_args, ctx) => show(ctx),
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (ctx.hasUI) event.systemPromptOptions.sections.vocab = PROMPT;
		else delete event.systemPromptOptions.sections.vocab;
	});

	pi.on("message_end", async (event) => {
		if (event.message.role !== "assistant") return;
		const found: Definition[] = [];
		let changed = false;
		const content = event.message.content.map((part) => {
			if (part.type !== "text" || !part.text.includes("<!--")) return part;
			const result = extract(part.text);
			if (result.text === part.text) return part;
			changed = true;
			found.push(...result.found);
			return { ...part, text: result.text };
		});
		if (!changed) return;
		remember(found);
		return { message: { ...event.message, content } };
	});
}
