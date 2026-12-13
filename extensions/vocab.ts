import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type Focusable, fuzzyFilter, getOsc8LinkAtColumn, hyperlink, Input, Markdown, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { liveTheme } from "./lib/live.ts";
import { shortcut } from "./lib/shortcuts.ts";

const FILE = join(getAgentDir(), "vocab.json");
const SHORTCUT = shortcut("vocab", "alt+w");
const WIDTH = 48;
const LIST_ROWS = 6;
const MEANING_ROWS = 4;
const BLOCK = /\s*<!--\s*vocab\b([\s\S]*?)(?:-->|$)/g;
const CHAT_MARK = "•";
// Protect terminal styling, links and image payloads while matching the visible text.
const CONTROL = /(\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(?:\x07|\x1b\\)))/g;
const ORIGINAL_INLINE = Symbol.for("dotfiles.pi.vocab.inline");
const ORIGINAL_TOKEN = Symbol.for("dotfiles.pi.vocab.token");
const ORIGINAL_RENDER = Symbol.for("dotfiles.pi.vocab.original");
const DRAWN_AT = Symbol.for("dotfiles.pi.vocab.generation");
const ORIGINAL_MOUSE = Symbol.for("dotfiles.pi.vocab.mouse");
const TAGGED = /\x1b\]8;;pi-vocab:\d+\x1b\\([\s\S]*?)\x1b\]8;;\x1b\\/g;

const PROMPT = `Define only specialized jargon the user may not know and needs to understand the reply, such as mutex or idempotency.
Skip everyday words, basic technical terms, and names that are just labels for projects, products, or games (like Tetris). When in doubt, leave it out.
Write each selected term in **bold** the first time it appears and list it in one hidden block at the end of the reply:

<!-- vocab
term | plain definition, at most 15 words, no jargon
-->

At most 5 terms per reply; omit the block if no term qualifies. Skip terms that are already bold earlier in this conversation. The user cannot see the block, so never mention it.`;

type Entries = Record<string, string>;
type Found = [term: string, meaning: string];

const normalize = (term: string) => term.trim().replace(/\s+/g, " ").toLowerCase();
let known = new Map<string, number>();
let names: string[] = [];
let mentions: RegExp | undefined;
const frames = new WeakMap<Markdown, { tagged: string[]; shown: string[] }>();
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
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function know(entries: Entries): void {
	const terms = [...new Set(Object.keys(entries).map(normalize).filter(Boolean))];
	if (terms.length === known.size && terms.every(term => known.has(term))) return;
	names = terms.sort((a, b) => b.length - a.length);
	known = new Map(names.map((term, i) => [term, i]));
	const choices = names.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"));
	const word = "[\\p{L}\\p{M}\\p{N}_]";
	mentions = choices.length ? new RegExp(`(?<!${word})(?:${choices.join("|")})(?!${word})`, "giu") : undefined;
}

function squiggle(word: string): string {
	const accent = liveTheme()?.getFgAnsi("accent").match(/\[38;([25]);([0-9;]+)m/);
	const colour = accent ? `\x1b[58:${accent[1]}:${accent[1] === "2" ? ":" : ""}${accent[2]!.replaceAll(";", ":")}m` : "";
	return `\x1b[4:3m${colour}${word}\x1b[59m\x1b[24m`;
}

// Pi carries links across soft wraps, even halfway through a word. Use them as temporary
// click targets during layout, then replace them with squiggles before the terminal sees them.
function tagMentions(text: string): string {
	if (!mentions) return text;
	const runs = text.split(CONTROL);
	const plain = runs.filter((_, i) => i % 2 === 0).join("");
	const matches = [...plain.matchAll(mentions)];
	if (!matches.length) return text;
	let start = 0, i = 0, linked = false;
	return runs.map((run, n) => {
		if (n % 2) {
			if (run.startsWith("\x1b]8;")) linked = !/^\x1b\]8;[^;]*;(?:\x07|\x1b\\)$/.test(run);
			return run;
		}
		const end = start + run.length;
		let at = start, out = "";
		while (i < matches.length && matches[i]!.index < end) {
			const match = matches[i]!, from = Math.max(start, match.index), to = Math.min(end, match.index + match[0].length);
			const part = run.slice(from - start, to - start);
			const id = known.get(normalize(match[0]));
			out += run.slice(at - start, from - start);
			out += part.replace(/\S+/g, word => linked || id === undefined ? squiggle(word) : hyperlink(word, `pi-vocab:${id}`));
			at = to;
			if (to < match.index + match[0].length) break;
			i++;
		}
		out += run.slice(at - start);
		start = end;
		return out;
	}).join("");
}

function underlineKnownTerms(): void {
	const prototype = Markdown?.prototype as any;
	if (typeof prototype?.renderInlineTokens !== "function" || typeof prototype.renderToken !== "function") return;
	const inline = prototype[ORIGINAL_INLINE] ??= prototype.renderInlineTokens;
	const token = prototype[ORIGINAL_TOKEN] ??= prototype.renderToken;
	const render = prototype[ORIGINAL_RENDER] ??= prototype.render;
	// Match the assembled phrase, not each nested bold/italic token independently.
	let depth = 0;
	prototype.renderInlineTokens = function (...args: unknown[]) {
		depth++;
		try {
			const text = inline.apply(this, args);
			return depth === 1 ? tagMentions(text) : text;
		} finally { depth--; }
	};
	prototype.renderToken = function (node: { type: string }, ...args: unknown[]) {
		const rows: string[] = token.call(this, node, ...args);
		// These blocks bypass inline rendering.
		return ["code", "html", "latexBlock"].includes(node.type) ? rows.map(tagMentions) : rows;
	};
	prototype.render = function (this: any, width: number): string[] {
		if (this[DRAWN_AT] !== known) {
			this[DRAWN_AT] = known;
			this.invalidate();
		}
		const tagged: string[] = render.call(this, width);
		if (!mentions) return tagged;
		const prior = frames.get(this);
		if (prior?.tagged === tagged) return prior.shown;
		const shown = tagged.map(line => line.replace(TAGGED, (_all, word) => squiggle(word)));
		frames.set(this, { tagged, shown });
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
		if (earlier || event.type !== "click" || event.button !== "left" || !openAt || known.size === 0) return earlier;
		this.render(event.width);
		const link = getOsc8LinkAtColumn(frames.get(this)?.tagged[event.y] ?? "", event.x);
		const id = link && /^pi-vocab:(\d+)$/.exec(link);
		const term = id ? names[Number(id[1])] : undefined;
		if (!term) return undefined;
		openAt(term);
		return { handled: true };
	};
}

function save(entries: Entries): void {
	const draft = `${FILE}.${process.pid}.tmp`;
	try {
		writeFileSync(draft, `${JSON.stringify(entries, null, 1)}\n`);
		renameSync(draft, FILE);
	} catch {}
}

function extract(text: string): { text: string; found: Found[] } {
	const found: Found[] = [];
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

function remember(found: Found[]): void {
	const entries = load();
	if (!entries) return;
	const stored = new Set(Object.keys(entries).map(normalize));
	let added = false;
	for (const [term, meaning] of found) {
		const lower = normalize(term);
		if (stored.has(lower)) continue;
		entries[term] = meaning;
		stored.add(lower);
		added = true;
	}
	if (added) save(entries);
	know(entries);
}

function usedInChat(ctx: ExtensionContext, entries: Entries): string[] {
	if (!mentions) return [];
	const stored = new Map(Object.keys(entries).map(term => [normalize(term), term]));
	const perReply: string[][] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const used: string[] = [];
		for (const part of entry.message.content) {
			if (part.type !== "text") continue;
			for (const match of part.text.matchAll(mentions)) {
				const term = stored.get(normalize(match[0]));
				if (term) used.push(term);
			}
		}
		perReply.push(used);
	}
	return [...new Set(perReply.reverse().flat())];
}

function newestFirst(entries: Entries, chat: string[]): string[] {
	const taken = new Set(chat);
	return [...chat, ...Object.keys(entries).reverse().filter((term) => !taken.has(term))];
}

class Dictionary implements Component, Focusable {
	private readonly tui: { requestRender(): void };
	private readonly theme: Theme;
	private readonly keys: Keys;
	private readonly entries: Entries;
	private readonly terms: string[];
	private readonly chat: Set<string>;
	private readonly close: () => void;
	private readonly input = new Input({ prompt: "> " });
	private shown: string[];
	private at = 0;

	constructor(tui: { requestRender(): void }, theme: Theme, keys: Keys, entries: Entries, chat: string[], selected: string | undefined, close: () => void) {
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

	select(wanted: string): void {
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
		const named = new Set(byName);
		const needle = query.toLowerCase();
		const byMeaning = this.terms.filter((term) => !named.has(term) && this.entries[term]!.toLowerCase().includes(needle));
		this.shown = [...byName, ...byMeaning];
	}

	private move(by: number): void {
		this.at = Math.max(0, Math.min(this.shown.length - 1, this.at + by));
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || (SHORTCUT !== undefined && matchesKey(data, SHORTCUT))) {
			this.close();
			return;
		}
		if (matchesKey(data, "ctrl+k") || this.keys.matches(data, "tui.select.up")) this.move(-1);
		else if (matchesKey(data, "ctrl+j") || this.keys.matches(data, "tui.select.down")) this.move(1);
		else if (matchesKey(data, "ctrl+h")) this.move(-LIST_ROWS);
		else if (matchesKey(data, "ctrl+l")) this.move(LIST_ROWS);
		else {
			const before = this.input.getValue();
			this.input.handleInput(data);
			if (this.input.getValue() !== before) this.filter();
		}
		this.tui.requestRender();
	}

	render(width: number): string[] {
		const inner = Math.min(width, WIDTH) - 4;
		if (inner < 20) return [];
		const { theme, shown, at } = this;
		const edge = (text: string) => theme.fg("border", text);
		const row = (text = "") => {
			const fitted = truncateToWidth(text, inner);
			return `${edge("│")} ${fitted}${" ".repeat(Math.max(0, inner - visibleWidth(fitted)))} ${edge("│")}`;
		};

		const lines = [
			`${edge("╭─ ")}${theme.fg("accent", "vocab")}${edge(` ${"─".repeat(inner - 20)} `)}${theme.fg("muted", `${CHAT_MARK} this chat`)}${edge(" ─╮")}`,
			row(this.input.render(inner)[0] ?? ""),
			row(),
		];

		const top = Math.max(0, Math.min(at - Math.floor(LIST_ROWS / 2), shown.length - LIST_ROWS));
		for (let i = 0; i < LIST_ROWS; i++) {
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
		const meaning = selected === undefined ? [] : wrapTextWithAnsi(this.entries[selected]!, inner);
		for (let i = 0; i < MEANING_ROWS; i++) lines.push(row(meaning[i] ?? ""));

		const count = ` ${shown.length ? at + 1 : 0}/${shown.length} `;
		lines.push(edge(`╰${"─".repeat(inner + 1 - count.length)}${count}─╯`));
		return lines;
	}

	invalidate(): void {}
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
				(tui: { requestRender(): void }, theme: Theme, keys: Keys, done: () => void) =>
					(open = new Dictionary(tui, theme, keys, entries, usedInChat(ctx, entries), selected, done)),
				{ overlay: true, overlayOptions: { anchor: "top-right", width: WIDTH, margin: 1 } },
			);
		} finally {
			open = undefined;
			opening = false;
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		openAt = (term) => void show(ctx, term);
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
		const found: Found[] = [];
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
