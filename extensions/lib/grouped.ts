// The drawing half of grouped.ts: turns a run of tool calls into the lines of one tree.
// Pure functions from calls to text, so they can be tested without a terminal.

import { basename, dirname } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { elapsed, thinkingRuns, thoughtLabel } from "./thoughts.ts";

export type Kind = "read" | "search" | "list" | "bash" | "edit" | "write" | "web_search" | "web_fetch" | "mcp" | "other" | "subagent" | "chat" | "artifact" | "thinking";
export type Color = "accent" | "success" | "error" | "dim" | "text" | "border" | "toolTitle" | "toolOutput" | "muted";
/** The two things the drawing needs from a theme. */
export interface Paint {
	fg(color: Color, text: string): string;
	bold(text: string): string;
	finish?(color: "dim" | "toolTitle", text: string): string;
	highlight?(text: string, amount: number): string;
}

const VERB: Record<Kind, string> = {
	read: "Read",
	search: "Searched",
	list: "Listed",
	bash: "Ran",
	edit: "Edited",
	write: "Wrote",
	web_search: "Searched the web for",
	web_fetch: "Fetched",
	mcp: "Called",
	other: "",
	subagent: "",
	chat: "",
	artifact: "",
	thinking: "",
};

/** Neighbouring finished calls of these kinds share one line: "Read a.ts, b.ts". */
const MERGES = new Set<Kind>(["read", "search", "list", "bash", "web_search", "web_fetch", "mcp"]);

export function kindOf(name: string): Kind {
	if (name === "grep" || name === "find") return "search";
	if (name === "ls") return "list";
	if (/^mcp__.+?__./.test(name)) return "mcp";
	return ["read", "bash", "edit", "write", "web_search", "web_fetch", "subagent", "chat", "artifact"].includes(name) ? (name as Kind) : "other";
}

// Each extension loads its own modules. Hand the tree the actual Pi component so
// expanded Markdown, nested section clicks and code-copy targets stay native.
export const ACTIVITY = Symbol.for("pi-config.grouped.activity");
export type Notice = "chat" | "compaction";
export type Attach = (id: string, kind: Notice, component: Component, theme: Theme, expanded: boolean) => Component | undefined;
export function activity(): Attach | undefined { return (globalThis as any)[ACTIVITY]; }
export function chatId(message: { timestamp: string | number; details?: unknown }): string {
	return `chat:${new Date(message.timestamp).getTime()}:${(message.details as { seq?: number })?.seq ?? ""}`;
}

export interface Call {
	notice?: Notice;
	component?: Component;
	detailsAt?: (width: number) => readonly string[];
	id: string;
	kind: Kind;
	/** What the line names: file names, patterns, or the programs a command runs. */
	values: string[];
	done: boolean;
	failed: boolean;
	waiting?: boolean;
	activity?: string;
	/** How long it has been running, for a call that is not done; how long a thought took (-1: not known). */
	elapsedMs: number;
	exitCode?: number;
	/** Open: `body` is drawn under its line. */
	open: boolean;
	body: readonly string[];
	standalone?: boolean;
	artifact?: { id: string; version: number; title: string; kind: string };
}

/** Untrusted text as one safe terminal line: no tool argument may bring its own control sequences. */
export function oneLine(raw: string): string {
	return raw
		.replace(/\x1b\[[0-9;:?]*[A-Za-z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
		.replace(/[\t\r\n]/g, " ")
		.replace(/[\x00-\x1f\x7f-\x9f]/g, "")
		.trim();
}

function exitCode(details: any, output: string): number | undefined {
	for (const key of ["exitCode", "exit_code"]) if (Number.isInteger(details?.[key])) return details[key];
	const match = /Command exited with code (\d+)$/.exec(output.trimEnd().split("\n").at(-1) ?? "");
	return match ? Number(match[1]) : undefined;
}

function changeCounts(diff: string): { plus: number; minus: number } {
	let plus = 0;
	let minus = 0;
	for (const line of diff.split("\n")) {
		// pi's diff lines are "+12 text" and "-12 text"; a patch's own "+++ file" header is not a change.
		if (line.startsWith("+") && !line.startsWith("+++ ")) plus++;
		if (line.startsWith("-") && !line.startsWith("--- ")) minus++;
	}
	return { plus, minus };
}

const WITH_SUBCOMMAND = new Set(["git", "zig", "npm", "pnpm", "yarn", "cargo", "go", "docker", "kubectl", "lodestar", "gh", "rex"]);

/** "git commit" from "GIT_PAGER=cat git commit -m x": the program, with its subcommand where that says more. */
function shortCommand(chunk: string): string | undefined {
	const words = chunk.split(/[ \t\r]+/).filter(Boolean);
	let word = words.shift();
	while (word !== undefined && (word.includes("=") || word === "env" || word === "command")) word = words.shift();
	if (word === undefined || /^[#<>]/.test(word)) return undefined;
	const command = basename(word.replace(/^['"]+|['"]+$/g, ""));
	const sub = words.shift();
	if (!WITH_SUBCOMMAND.has(command) || sub === undefined || /^[-<>]/.test(sub)) return command;
	if (command === "zig" && sub === "build" && words[0] === "test") return "zig build test";
	return `${command} ${sub}`;
}

/** A preview, not a shell parser: only separators outside quotes start a new command. */
export function commands(command: string): string[] {
	const names: string[] = [];
	let start = 0;
	let quote = "";
	let escaped = false;
	const take = (end: number) => {
		const name = shortCommand(command.slice(start, end));
		if (name) names.push(oneLine(name));
		start = end + 1;
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i]!;
		if (escaped) escaped = false;
		else if (c === "\\" && quote !== "'") escaped = true;
		else if (quote) quote = c === quote ? "" : quote;
		else if (c === "'" || c === '"' || c === "`") quote = c;
		else if (c === "&" && i > 0 && (command[i - 1] === ">" || command[i - 1] === "<")) continue;
		else if (c === ";" || c === "\n" || c === "|" || c === "&") take(i);
	}
	take(command.length);
	return names.length ? counted(names) : ["…"];
}

/** Keep first-use order, including for repeated stages of a pipeline. */
export function counted(names: string[]): string[] {
	const counts = new Map<string, number>();
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
	return [...counts].map(([name, count]) => count === 1 ? name : `${name} ×${count}`);
}

export function readLabel(path: string): string {
	const parent = basename(dirname(path));
	return basename(path) === "SKILL.md" && parent && ![".", "..", "/"].includes(parent) ? `skill ${parent}` : basename(path);
}

export interface Tool {
	name: string;
	args: any;
	done: boolean;
	isError: boolean;
	waiting?: boolean;
	details?: any;
	/** The text of the result. */
	output: string;
}

/** What a tool call's line says. `fallback` labels the tools this file has no words for. */
export function describe(tool: Tool, fallback = ""): Pick<Call, "kind" | "values" | "failed" | "exitCode" | "standalone" | "artifact" | "waiting" | "activity"> {
	const kind = kindOf(tool.name);
	const args = tool.args ?? {};
	const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
	const path = text("file_path") || text("path");
	const failed = tool.done && tool.isError;
	let value: string;
	switch (kind) {
		case "read": {
			const label = readLabel(path);
			const first = Number.isInteger(args.offset) ? args.offset : 1;
			value = Number.isInteger(args.limit) ? `${label} L${first}-${first + Math.max(0, args.limit - 1)}` : Number.isInteger(args.offset) ? `${label} L${first}` : label;
			break;
		}
		case "search":
			value = text("pattern");
			break;
		case "list":
			value = path || ".";
			break;
		case "edit": {
			const diff = tool.done && !tool.isError && typeof tool.details?.diff === "string" ? changeCounts(tool.details.diff) : undefined;
			value = !diff ? path : diff.minus === 0 ? `${path} +${diff.plus}` : `${path} +${diff.plus} / -${diff.minus}`;
			break;
		}
		case "write": {
			const content = text("content");
			value = !content || tool.isError ? path : `${path} +${content.split("\n").length - (content.endsWith("\n") ? 1 : 0)}`;
			break;
		}
		case "web_search":
			value = text("query");
			break;
		case "web_fetch":
			try {
				value = new URL(text("url")).host || text("url");
			} catch {
				value = text("url");
			}
			break;
		case "mcp": {
			const name = tool.name.slice(5);
			const split = name.indexOf("__", 1);
			value = `${name.slice(0, split)}/${name.slice(split + 2)}`;
			break;
		}
		case "bash":
			value = "";
			break;
		default:
			value = fallback || tool.name;
	}
	const values = kind === "bash" ? commands(text("command")) : [oneLine(value) || "…"];
	let activity: string | undefined;
	if (!tool.done) {
		// Don't show arbitrary arguments (e.g. file contents) in a running tool's label.
		const target = values[0] === "…" ? "" : values.join(", ");
		switch (kind) {
			case "read": activity = `Reading ${readLabel(path)}`; break;
			case "search": activity = target ? `Searching for ${target}` : "Searching"; break;
			case "list": activity = `Listing ${path}`; break;
			case "edit": activity = `Editing ${path}`; break;
			case "write": activity = `Writing ${path}`; break;
			case "bash": activity = `Running ${target || "a command"}`; break;
			case "web_search": activity = target ? `Searching the web for ${target}` : "Searching the web"; break;
			case "web_fetch": activity = `Fetching ${target}`; break;
			case "chat": case "subagent": activity = target; break;
			default: activity = `Running ${tool.name}`;
		}
		activity = oneLine(tool.waiting ? `Waiting · ${tool.name}` : activity);
	}
	const standalone = showsArtifact(tool.name, args);
	const page = standalone && tool.done && !failed && tool.details;
	return {
		kind,
		waiting: tool.waiting,
		activity,
		standalone,
		artifact: page && typeof page.id === "string" && Number.isSafeInteger(page.version) && page.version > 0
			&& typeof page.title === "string" && typeof page.kind === "string" ? page : undefined,
		values,
		failed,
		exitCode: failed && kind === "bash" ? exitCode(tool.details, tool.output) : undefined,
	};
}

interface Style {
	paint: Paint;
	color: Color;
	/** bash: the program in bold, its subcommand dim. */
	commandNames?: boolean;
}

function styled(style: Style, entry: string): string {
	if (!style.commandNames || entry === "…") return style.paint.fg(style.color, entry);
	const end = entry.indexOf(" ") === -1 ? entry.length : entry.indexOf(" ");
	return style.paint.fg("text", style.paint.bold(entry.slice(0, end))) + (end < entry.length ? style.paint.fg("dim", entry.slice(end)) : "");
}

const more = (count: number) => ` +${count} more`;

/** Fit whole entries, keeping room for the count of what was left out. */
function fitted(style: Style, prefix: string, values: string[], suffix: string, width: number): string {
	const { paint } = style;
	let out = paint.fg(style.color, prefix);
	const separator = paint.fg(style.commandNames ? "dim" : style.color, ", ");
	const tail = suffix ? paint.fg("dim", suffix) : "";
	let remaining = Math.max(0, width - visibleWidth(prefix) - visibleWidth(suffix));
	const full = values.reduce((sum, value) => sum + visibleWidth(value), 2 * (values.length - 1));
	if (full <= remaining) return truncateToWidth(out + values.map((value) => styled(style, value)).join(separator) + tail, width, "…");
	for (const [i, value] of values.entries()) {
		const hidden = values.length - i - 1;
		const reserve = hidden === 0 ? 0 : more(hidden).length;
		const cells = visibleWidth(value) + (i === 0 ? 0 : 2);
		if (cells + reserve > remaining) {
			if (i > 0) out += paint.fg("dim", more(values.length - i));
			else if (remaining > reserve) out += truncateToWidth(styled(style, value), remaining - reserve, "…") + (hidden ? paint.fg("dim", more(hidden)) : "");
			else if (values.length > 1) out += paint.fg("dim", more(values.length));
			break;
		}
		out += (i > 0 ? separator : "") + styled(style, value);
		remaining -= cells;
	}
	return truncateToWidth(out + tail, width, "…");
}

/** Calls drawn as one line: a call, or neighbours of one kind that merged. */
interface Run {
	first: Call;
	values: string[];
	ids: string[];
}

export function commandPreview(paint: Paint, command: string, running: boolean, width: number): string {
	return fitted({ paint, color: "dim", commandNames: true }, running ? "Running " : "Ran ", commands(command), "", width);
}

const letters = new Intl.Segmenter();
function signal(paint: Paint, text: string, width: number): string {
	const label = truncateToWidth(text, width, "…");
	if (!paint.highlight) return paint.fg("text", label);
	const center = Math.floor(Date.now() / 120) % 14 / 14 * (visibleWidth(label) + 10) - 5;
	let col = 0, out = "";
	for (const { segment } of letters.segment(label)) {
		const cells = visibleWidth(segment);
		const amount = 1 - Math.abs(col + cells / 2 - center) / 5;
		out += paint.highlight(segment, Math.max(0, amount));
		col += cells;
	}
	return out;
}

function runLine(paint: Paint, run: Run, width: number, task?: string): string {
	const call = run.first;
	if (call.kind === "thinking") {
		const label = thoughtLabel(!call.done, call.elapsedMs < 0 ? undefined : call.elapsedMs);
		return call.done ? paint.fg("dim", truncateToWidth(label, width, "…")) : signal(paint, label, width);
	}
	if (!call.done) {
		if (call.waiting) return signal(paint, call.activity ?? "Waiting", width);
		const label = ((call.kind === "subagent" || call.kind === "chat") ? call.activity : task || call.activity) ?? "Running";
		const time = elapsed(call.elapsedMs), room = width - time.length;
		if (room < 12) return signal(paint, label, width);
		const action = signal(paint, label, room - 2);
		return action + " ".repeat(Math.max(0, room - visibleWidth(action))) + paint.fg("dim", time);
	}
	const prefix = !call.failed ? VERB[call.kind] : call.kind === "bash" && call.exitCode !== undefined ? `Exited ${call.exitCode}` : "Failed";
	const style: Style = { paint, color: call.failed ? "error" : "dim", commandNames: call.kind === "bash" };
	return fitted(style, prefix ? `${prefix} ` : "", run.values, "", width);
}

export interface Row {
	text: string;
	/** The calls a click on this row opens or closes; empty for a row that does nothing. */
	ids?: string[];
	artifact?: { id: string; version: number; x: number; width: number };
	branch?: string;
	batch?: string;
	preview?: boolean;
	notice?: { id: string; x: number; y: number; width: number; height: number };
	body?: true;
}

export const GUTTER = 4;
export const gutter = (mark: string) => ` ${mark}${mark === "├" || mark === "└" ? "─" : " "} `;
// With less than two cells after the gutter, even one wide glyph can overflow.
export const detailLine = (line: string, width: number) => width < GUTTER + 2 ? truncateToWidth(line, width, "") : line;

function runsOf(calls: Call[], merge: boolean): Run[] {
	const runs: Run[] = [];
	const joins = (one: Call) => one.done && !one.failed && !one.open;
	for (const call of calls) {
		const previous = runs.at(-1);
		if (merge && previous && MERGES.has(call.kind) && previous.first.kind === call.kind && joins(call) && joins(previous.first)) {
			previous.values.push(...call.values);
			previous.ids.push(call.id);
		} else runs.push({ first: call, values: [...call.values], ids: [call.id] });
	}
	return runs;
}

function counts(calls: Call[]): string {
	const tools = calls.filter(c => !c.notice && c.kind !== "thinking").length;
	const count = (n: number, what: string) => n ? `${n} ${what}${n === 1 ? "" : "s"}` : "";
	return [count(tools, "tool call"), count(calls.filter(c => c.notice === "chat").length, "chat"),
		count(calls.filter(c => c.notice === "compaction").length, "compaction"),
		!tools && count(calls.filter(c => c.kind === "thinking").length, "thought")].filter(Boolean).join(" · ");
}

interface Options { finished?: boolean; expanded?: boolean; branches?: Set<string>; task?: string }

/** Folded trees show one live action or the last result. Only open branches render bodies. */
export function draw(paint: Paint, calls: Call[], width: number, options: Options = {}): Row[] {
	if (!calls.length) return [];
	const rows: Row[] = [];
	const border = (mark: string) => paint.fg("border", gutter(mark));
	const cut = (line: string) => truncateToWidth(line, width, "…");
	const status = (part: Call[]) => {
		const failed = part.filter(c => c.failed).length;
		return failed ? paint.fg("error", ` · ${failed} failed`) : "";
	};
	const open = (key: string) => options.expanded || options.branches?.has(key);
	const first = calls[0]!;
	if (calls.length === 1 && first.artifact) {
		const { id, version, title, kind } = first.artifact;
		const label = oneLine(kind);
		const name = paint.fg("accent", "\u{F0F58}") + "  " + paint.bold(oneLine(title));
		const info = paint.fg("dim", `   ${label === "html" ? "HTML" : label.charAt(0).toUpperCase() + label.slice(1)} · v${version}`);
		const size = Math.min(width, Math.max(32, visibleWidth(name) + 6, visibleWidth(info) + 6));
		const x = Math.floor((width - size) / 2);
		const edge = (s: string) => paint.fg("border", s);
		const bar = "─".repeat(Math.max(0, size - 2));
		const line = (s: string) => {
			const content = truncateToWidth(s, Math.max(0, size - 6), "…");
			return edge("│") + "  " + content + " ".repeat(Math.max(0, size - 4 - visibleWidth(content))) + edge("│");
		};
		const lines = size < 10 ? [name] : [edge(`╭${bar}╮`), line(name), line(info), edge(`╰${bar}╯`)];
		return lines.map(s => ({ text: cut(" ".repeat(x) + s), artifact: { id, version, x, width: size } }));
	}
	const mixed = calls.some(c => c.notice);
	const live = calls.findLast(c => !c.done);
	const bullet = paint.fg(calls.some(c => c.failed) ? "error" : live ? "accent" : "success", gutter("●"));
	const single = calls.length === 1 && (first.standalone || first.kind === "thinking");
	const steps = (part: Call[], prefix = "", preview = false, batch = `batch:${part[0]!.id}`) => {
		const inner = Math.max(0, width - visibleWidth(prefix) - GUTTER);
		const runs = runsOf(part, !mixed);
		for (const [i, run] of runs.entries()) {
			const last = i === runs.length - 1;
			const call = run.first;
			const badge = preview && call.done && call.kind !== "thinking" ? paint.fg(call.failed ? "error" : "success", call.failed ? "✗ " : "✓ ") : "";
			const line = runLine(paint, run, Math.max(0, inner - visibleWidth(badge)), last ? options.task : undefined);
			rows.push({ text: cut(prefix + (single ? bullet : border(last ? "└" : "├")) + badge + line), ids: run.ids, batch, preview });
			if (preview || !call.open) continue;
			const pad = prefix + border(last ? " " : "│");
			for (const line of call.detailsAt?.(Math.max(1, inner)) ?? call.body) {
				rows.push({ text: width - visibleWidth(pad) < 2 ? cut(pad + line) : pad + line, ids: run.ids, body: true });
			}
		}
	};
	const notice = (call: Call, stem?: string, preview = false) => {
		const indent = stem ? (call.notice === "chat" ? GUTTER : GUTTER - 1) : 0;
		const room = Math.max(1, width - indent);
		const lines = call.component!.render(room);
		const prefix = paint.fg("border", gutter(stem === "├" ? "│" : " ").slice(0, indent));
		for (const [y, line] of lines.entries()) {
			if (y && preview && call.done) break;
			const head = stem ? line.replace(/[○≡] /, `${stem}─`) : line;
			rows.push({ text: y ? cut(prefix + line) : cut(head), body: y ? true : undefined, preview,
				notice: { id: call.id, x: y ? indent : 0, y, width: room, height: lines.length } });
		}
	};
	if (single) steps(calls);
	else if (calls.length === 1 && first.notice) notice(first);
	else {
		const title = counts(calls);
		const label = live ? paint.fg("text", title) : paint.finish?.("dim", title) ?? paint.fg("dim", title);
		rows.push({ text: cut(bullet + label + status(calls)), branch: "root" });
		if (!open("root")) {
			if (live || !options.finished) {
				const current = live ?? calls.at(-1)!;
				if (current.notice) notice(current, "└", true);
				else {
					let start = calls.indexOf(current);
					while (start && !calls[start - 1]!.notice) start--;
					steps([current], "", true, `batch:${calls[start]!.id}`);
				}
			}
		} else if (!mixed) steps(calls);
		else for (let i = 0; i < calls.length;) {
			const at = i++, call = calls[at]!;
			if (!call.notice) while (i < calls.length && !calls[i]!.notice) i++;
			const last = i === calls.length, stem = last ? "└" : "├";
			if (call.notice) { notice(call, stem); continue; }
			const part = calls.slice(at, i), branch = `batch:${call.id}`;
			rows.push({ text: cut(border(stem) + paint.fg("dim", counts(part)) + status(part)), branch });
			const prefix = paint.fg("border", gutter(last ? " " : "│").slice(0, GUTTER - 1));
			const current = part.findLast(c => !c.done);
			if (open(branch)) steps(part, prefix);
			else if (current) steps([current], prefix, true, branch);
		}
	}
	return rows;
}

// --- What belongs to a group -------------------------------------------------------------
// One group holds everything the agent does in a turn, in order: its tool calls, its thoughts,
// and what it says between tool calls. The answer itself, and my messages, end the group.

/** Tools with their own renderer. Successful todo updates draw only in the task panel. */
export const STANDALONE = new Set(["todo", "ask_user", "figure", "codemode"]);

export function visibleTodoError(result: { toolName: string; isError?: boolean; details?: unknown }): boolean {
	return result.toolName === "todo" && !!(result.isError || (result.details as { error?: unknown } | undefined)?.error);
}

const showsArtifact = (name: string, args: any) => name === "artifact" && ["publish", "from_screen", "show"].includes(args?.action);

export interface Part {
	type: string;
	text?: string;
	thinking?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
}

export interface Reply {
	content?: unknown;
	timestamp?: unknown;
	stopReason?: string;
}

/** What the transcript holds, in order: tool calls, thoughts, and the things that end a group. */
type GroupItem = { id: string; tool?: string; notice?: boolean; thought?: string; /** A thought's reply and place in it, for its timing. */ at?: unknown; index?: number; live?: boolean };
export type Item = GroupItem | "break";

/**
 * A reply with no words that goes on to call tools, all of them lines of the tree: it draws
 * nothing itself. A reply with words draws them, so they break the tree. A failed reply is drawn as pi draws it.
 */
export function folds(reply: Reply, byTool: Groups["byTool"]): boolean {
	if (!Array.isArray(reply.content) || reply.stopReason === "error" || reply.stopReason === "aborted" || reply.stopReason === "length") return false;
	const parts = reply.content as Part[];
	if (parts.some((part) => part.type === "text" && part.text?.trim())) return false;
	const tools = parts.filter((part) => part.type === "toolCall");
	return tools.length > 0 && tools.every((part) => part.id && byTool.has(part.id) && !STANDALONE.has(part.name ?? "") && !showsArtifact(part.name ?? "", part.arguments));
}

/** One assistant reply as items. `streaming`: its last thought is still being written. */
export function scan(reply: Reply, streaming = false): Item[] {
	if (!Array.isArray(reply.content)) return [];
	const parts = reply.content as Part[];
	const failed = reply.stopReason === "error" || reply.stopReason === "aborted";
	const items: Item[] = [];
	for (const [index, part] of parts.entries()) {
		if (part.type === "text" && part.text?.trim()) items.push("break");
		else if (part.type === "toolCall" && part.name === "todo") continue;
		else if (part.type === "toolCall" && part.id && (part.name === "codemode" || showsArtifact(part.name ?? "", part.arguments))) items.push("break", { id: part.id, tool: part.name }, "break");
		else if (part.type === "toolCall" && part.id && STANDALONE.has(part.name ?? "")) items.push("break");
		else if (part.type === "toolCall" && part.id) items.push({ id: part.id, tool: part.name });
		else if (part.type === "thinking" && !failed) {
			const live = streaming && index === parts.length - 1, thought = part.thinking?.trim() ?? "";
			if (thought || live) items.push({ id: `thought:${reply.timestamp}:${index}`, thought, at: reply.timestamp, index, live });
		}
	}
	return items;
}

export interface Groups {
	/** id of every grouped tool call -> its group. */
	byTool: Map<string, GroupItem[]>;
	/** Until there is a tool row, a run of thoughts is drawn at its first thought. */
	thoughtHeads: Map<string, GroupItem[]>;
	/** The thoughts that are lines of some tree, so nothing else draws them. */
	inTree: Set<string>;
	/** The only group that can still grow. */
	tail?: GroupItem[];
	/** The first tool call of the group whose last thought is still being written. */
	liveHead?: string;
}

/** Cuts the items into groups. What the agent says ends a group, so its words sit between two trees. */
export function groupItems(items: readonly Item[], thoughtsInTree: boolean): Groups {
	const groups: Groups = { byTool: new Map(), thoughtHeads: new Map(), inTree: new Set() };
	let current: GroupItem[] = [];
	const close = () => {
		const tool = current.find((item) => item.tool);
		const head = tool ?? (thoughtsInTree ? current[0] : undefined);
		if (head) {
			if (!tool) groups.thoughtHeads.set(head.id, current);
			for (const item of current) {
				if (item.tool) groups.byTool.set(item.id, current);
				else if (thoughtsInTree) groups.inTree.add(item.id);
				if (item.live && thoughtsInTree && tool) groups.liveHead = tool.id;
			}
		}
		current = [];
	};
	for (const item of items) {
		if (item === "break") close();
		else {
			if (!thoughtsInTree && item.thought !== undefined) close();
			current.push(item);
		}
	}
	if (current.length) groups.tail = current;
	close();
	return groups;
}

/** The ids of a reply's thought rows as pi draws them: neighbouring thinking parts are one row. */
export function thoughtRows(reply: Reply): string[][] {
	if (!Array.isArray(reply.content)) return [];
	return thinkingRuns(reply.content).map(({ members }) => members.map((index) => `thought:${reply.timestamp}:${index}`));
}

/**
 * A reply's rows without the thought rows the tree already shows. `isThought` finds a thought
 * row; `hide[n]` says whether the n-th one goes, along with the blank row that set it apart.
 * Null when the rows do not match what was expected: the caller then leaves them alone.
 */
export function withoutThoughts(rows: readonly string[], isThought: (row: string) => boolean, isBlank: (row: string) => boolean, hide: readonly boolean[]): number[] | null {
	const at = rows.flatMap((row, index) => (isThought(row) ? [index] : []));
	if (at.length !== hide.length) return null;
	const gone = new Set<number>();
	for (const [n, index] of at.entries()) {
		if (!hide[n]) continue;
		gone.add(index);
		if (index + 1 < rows.length && isBlank(rows[index + 1]!)) gone.add(index + 1);
		else if (index > 0 && isBlank(rows[index - 1]!)) gone.add(index - 1);
	}
	const kept = rows.flatMap((_row, index) => (gone.has(index) ? [] : [index]));
	return kept.every((index) => isBlank(rows[index]!)) ? [] : kept;
}
