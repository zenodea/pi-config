// The drawing half of grouped.ts: turns a run of tool calls into the lines of one tree.
// Pure functions from calls to text, so they can be tested without a terminal.

import { basename, dirname } from "node:path";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { thinkingRuns, thoughtLabel } from "./thoughts.ts";

export type Kind = "read" | "search" | "list" | "bash" | "edit" | "write" | "web_search" | "web_fetch" | "mcp" | "other" | "subagent" | "chat" | "artifact" | "thinking";
export type Color = "accent" | "success" | "error" | "dim" | "text";
/** The two things the drawing needs from a theme. */
export interface Paint {
	fg(color: Color, text: string): string;
	bold(text: string): string;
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

export interface Call {
	id: string;
	kind: Kind;
	/** What the line names: file names, patterns, or the programs a command runs. */
	values: string[];
	done: boolean;
	failed: boolean;
	/** How long it has been running, for a call that is not done; how long a thought took (-1: not known). */
	elapsedMs: number;
	exitCode?: number;
	/** Open: `body` is drawn under its line. */
	open: boolean;
	body: readonly string[];
	/** A publish notification is a standalone line, not a tool tree. */
	standalone?: boolean;
	/** A link shown after the line when it fits whole: a published artifact's address. */
	address?: string;
}

/** Untrusted text as one safe terminal line: no tool argument may bring its own control sequences. */
export function oneLine(raw: string): string {
	return raw
		.replace(/\x1b\[[0-9;:?]*[A-Za-z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
		.replace(/[\t\r\n]/g, " ")
		.replace(/[\x00-\x1f\x7f]/g, "")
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
	return names.length ? names : ["…"];
}

export interface Tool {
	name: string;
	args: any;
	done: boolean;
	isError: boolean;
	details?: any;
	/** The text of the result. */
	output: string;
}

/** What a tool call's line says. `fallback` labels the tools this file has no words for. */
export function describe(tool: Tool, fallback = ""): Pick<Call, "kind" | "values" | "failed" | "exitCode" | "standalone"> {
	const kind = kindOf(tool.name);
	const args = tool.args ?? {};
	const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
	const path = text("file_path") || text("path");
	const failed = tool.done && tool.isError;
	let value: string;
	switch (kind) {
		case "read": {
			const parent = basename(dirname(path));
			const label = basename(path) === "SKILL.md" && parent && ![".", "..", "/"].includes(parent) ? `skill ${parent}` : basename(path);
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
	return {
		kind,
		standalone: publishes(tool.name, args),
		values: kind === "bash" ? commands(text("command")) : [oneLine(value) || "…"],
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

function runLine(paint: Paint, run: Run, width: number, spinner: string, suffix: string, header: boolean): string {
	const call = run.first;
	if (call.kind === "thinking") {
		const spin = call.done ? "" : `${paint.fg("accent", spinner)} `;
		return spin + paint.fg(call.done ? "dim" : "text", truncateToWidth(thoughtLabel(!call.done, call.elapsedMs < 0 ? undefined : call.elapsedMs), Math.max(0, width - visibleWidth(spin)), "…"));
	}
	let prefix = VERB[call.kind];
	let spin = "";
	if (!call.done) {
		spin = `${paint.fg("accent", spinner)} `;
		if (call.kind !== "subagent" && call.kind !== "chat") {
			prefix = "Running";
			const seconds = Math.floor(call.elapsedMs / 1000);
			if (call.elapsedMs > 2000) suffix = (seconds < 60 ? ` (${seconds}s)` : ` (${Math.floor(seconds / 60)}m${seconds % 60}s)`) + suffix;
		}
	} else if (call.failed) {
		prefix = call.kind === "bash" && call.exitCode !== undefined ? `Exited ${call.exitCode}` : "Failed";
	}
	const style: Style = { paint, color: call.failed ? "error" : header && !call.done ? "text" : "dim", commandNames: call.kind === "bash" };
	const line = spin + fitted(style, prefix ? `${prefix} ` : "", run.values, suffix, Math.max(0, width - visibleWidth(spin)));
	// Only a complete address is shown, as a link the terminal can open.
	const url = call.address;
	if (!url || /[\x00-\x1f\x7f]/.test(url) || visibleWidth(line) + 3 + visibleWidth(url) > width) return line;
	return line + paint.fg("dim", " · ") + paint.fg("dim", `\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\`);
}

export interface Row {
	text: string;
	/** The calls a click on this row opens or closes; empty for a row that does nothing. */
	ids: string[];
	body?: true;
}

/**
 * A tree starts with a summary and its first entry, even when no other event follows.
 * Each entry opens on its own; the group as a whole does not.
 */
export function draw(paint: Paint, calls: Call[], width: number, spinner: string): Row[] {
	if (!calls.length) return [];
	let toolCount = 0;
	const runs: Run[] = [];
	let pending = false;
	let failed = 0;
	for (const call of calls) {
		if (call.kind !== "thinking") toolCount++;
		pending ||= !call.done;
		if (call.failed) failed++;
		const previous = runs.at(-1);
		const joins = (one: Call) => one.done && !one.failed && !one.open;
		if (previous && MERGES.has(call.kind) && previous.first.kind === call.kind && joins(call) && joins(previous.first)) {
			previous.values.push(...call.values);
			previous.ids.push(call.id);
		} else {
			runs.push({ first: call, values: [...call.values], ids: [call.id] });
		}
	}
	const status = failed ? ` · ${failed} failed` : "";
	const bullet = paint.fg(pending ? "accent" : failed ? "error" : "success", "● ");
	const rows: Row[] = [];
	const branched = !(calls.length === 1 && calls[0]!.standalone);
	if (!branched) {
		rows.push({ text: bullet + runLine(paint, runs[0]!, width - 2, spinner, status, true), ids: runs[0]!.ids });
	} else {
		const title = toolCount ? `${toolCount} tool call${toolCount === 1 ? "" : "s"}` : runs.length === 1 ? "Thought" : `${runs.length} thoughts`;
		rows.push({ text: bullet + fitted({ paint, color: pending ? "text" : "dim" }, "", [title], status, width - 2), ids: [] });
	}
	for (const [i, run] of runs.entries()) {
		const last = i + 1 === runs.length;
		if (branched) rows.push({ text: paint.fg("accent", last ? "└ " : "├ ") + runLine(paint, run, width - 2, spinner, "", false), ids: run.ids });
		const pad = last ? "  " : paint.fg("accent", "│ ");
		// A click in an open entry's output closes it.
		if (run.first.open) for (const line of run.first.body) rows.push({ text: pad + line, ids: run.ids, body: true });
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

/** A published artifact is in the tree's style but stands alone: one line with its address. */
export const publishes = (name: string, args: any) => name === "artifact" && args?.action === "publish";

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
type GroupItem = { id: string; tool?: string; thought?: string; /** A thought's reply and place in it, for its timing. */ at?: unknown; index?: number; live?: boolean };
export type Item = GroupItem | "break";

/**
 * A reply with no words that goes on to call tools, all of them lines of the tree: it draws
 * nothing itself. A reply with words draws them, so they break the tree. A failed reply is drawn as pi draws it.
 */
export function folds(reply: Reply): boolean {
	if (!Array.isArray(reply.content) || reply.stopReason === "error" || reply.stopReason === "aborted") return false;
	const parts = reply.content as Part[];
	if (parts.some((part) => part.type === "text" && part.text?.trim())) return false;
	const tools = parts.filter((part) => part.type === "toolCall");
	return tools.length > 0 && tools.every((part) => !STANDALONE.has(part.name ?? "") && !publishes(part.name ?? "", part.arguments));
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
		else if (part.type === "toolCall" && part.id && STANDALONE.has(part.name ?? "")) items.push("break");
		else if (part.type === "toolCall" && part.id && publishes(part.name ?? "", part.arguments)) items.push("break", { id: part.id, tool: part.name }, "break");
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
		else current.push(item);
	}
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
