/**
 * Grouped - consecutive tool calls drawn as one tree instead of one box each.
 *
 *   ● Searched, read files, edited files, and more · 1 failed
 *   ├ Searched cache_warm
 *   ├ Read interactive-mode.js, fork_picker.zig, sessions.zig
 *   ├ Thought
 *   ├ Edited src/session.zig +58 / -18
 *   └ Exited 1 zig fmt, zig build test
 *
 * A turn is one group: everything the agent does between my message and its
 * answer, in order. Its thoughts are lines of the tree, and so is what it says
 * on the way to a tool call; pi's own rows for those are left out. Neighbouring
 * calls of one kind share a line. A running call spins and says how long it has
 * run. Click a line to open that entry: the call and its output as pi would
 * have drawn them (a thought or a remark: its text). ctrl+o opens every entry.
 *
 * todo, ask_user, figure and codemode keep their own look and end a group. A
 * published artifact is a line of its own, with its address as a link. With
 * every thought shown in full (ctrl+t), thoughts and remarks stay where pi
 * draws them and a remark ends a group.
 *
 * /grouped turns it off and on (remembered in <agent dir>/grouped.json); the
 * calls already on screen keep the look they were drawn with.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AssistantMessageComponent, type ExtensionAPI, type ExtensionContext, getAgentDir, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { type Component, Container, type TuiMouseEvent, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { label as boardLabel } from "./board.ts";
import { type Call, describe, draw, folds, groupItems, type Groups, type Item, oneLine, publishes, type Row, scan, STANDALONE, thoughtRows, withoutThoughts } from "./lib/grouped.ts";
import { THOUGHT_MARK, thoughtMs } from "./lib/thoughts.ts";

const STATE_FILE = join(getAgentDir(), "grouped.json");
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ORIGINAL_RENDER = Symbol.for("pi-config.grouped.render");
// The marks pi puts before a row so a terminal knows where a reply starts and ends.
const MARKS = /^(?:\x1b\]133;[A-Z][^\x07]*\x07)*/;

/** What is known about one tool call's row. */
interface Entry {
	name: string;
	args: any;
	result?: { content?: { type: string; text?: string }[]; details?: unknown };
	partial: boolean;
	isError: boolean;
	startedAt?: number;
	/** Opened by a click. */
	open: boolean;
	/** pi's own renderers for this tool, used for the body of an open entry. */
	inner?: ToolRenderers;
	theme?: Theme;
	context?: any;
	innerCall?: Component;
	innerResult?: Component;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

function subagentLabel(args: any, details: any, done: boolean): string {
	const name = text(args?.agent);
	switch (args?.action) {
		case "message":
			return `Messaged ${name}  ${text(args.message).trim().split("\n")[0]}`;
		case "wait": {
			const agents = Array.isArray(details?.agents) ? details.agents.filter((agent: unknown) => typeof agent === "string") : [];
			return `${done ? "Waited" : "Waiting"} for ${name || agents.join(", ") || "subagents"}`;
		}
		case "status":
			return `Checked ${name || "subagents"}`;
		case "stop":
			return `Stopped ${name}`;
		case "close":
			return `Closed ${name}`;
		default:
			return "subagent";
	}
}

function artifactLabel(args: any, details: any, finished: boolean): string {
	const action = text(details?.action) || text(args?.action);
	if (!finished) return `artifact ${action}`;
	const title = text(details?.title) || text(args?.title);
	const version = Number.isInteger(details?.version) ? details.version : Number.isInteger(args?.version) ? args.version : undefined;
	const versioned = version === undefined ? "" : ` v${version}`;
	if (action === "quickstart") return `Artifact quickstart (${text(args?.intent) || "other"})`;
	if (action === "list") return "Listed artifacts";
	if (action === "read") return `Read artifact ${title}${versioned}`;
	if (action === "publish") return `Published ${title}${version === undefined ? "" : ` · v${version}`}`;
	const verbs: Record<string, string> = { comments: "Read comments on", reply_comment: "Replied to a comment on", resolve_comment: "Resolved a comment on", pin: "Pinned artifact", unpin: "Unpinned artifact", delete: "Deleted artifact", open: "Opened artifact" };
	return verbs[action] ? `${verbs[action]} ${title || "artifact"}` : `Artifact ${action}`;
}

/** A line for a tool the tree has no verb for. */
function fallback(entry: Entry, done: boolean): string {
	const { name, args } = entry;
	const details = entry.result?.details as any;
	if (name === "board") return boardLabel(args ?? {});
	if (name === "subagent") return subagentLabel(args, details, done);
	if (name === "artifact") return artifactLabel(args, details, done && !entry.isError);
	const first = Object.values(args ?? {}).find((value) => typeof value === "string" && value.length > 0) as string | undefined;
	return first ? `${name} ${first.split("\n")[0]}` : name;
}

export default function (pi: ExtensionAPI) {
	let enabled = true;
	try {
		enabled = JSON.parse(readFileSync(STATE_FILE, "utf8")).enabled !== false;
	} catch {
		// No file yet: on.
	}

	const entries = new Map<string, Entry>();
	const openThoughts = new Set<string>();
	/** Finished messages, then the reply being streamed. */
	let committed: Item[] = [];
	let streaming: Item[] = [];
	/** Thoughts are lines of the tree while pi hides thinking blocks. */
	let thoughtsInTree = false;
	/** Which items share a tree, rebuilt when the items change. */
	let groups: Groups | undefined;
	let frame = 0;
	let timer: ReturnType<typeof setInterval> | undefined;

	const changed = () => {
		groups = undefined;
		for (const entry of entries.values()) entry.context?.invalidate?.();
	};

	const grouping = (): Groups => (groups ??= groupItems([...committed, ...streaming], thoughtsInTree));
	const groupOf = (id: string): Item[] | undefined => grouping().byTool.get(id);

	/** The transcript as it is stored: after a resume, a fork, or a jump in the tree. */
	const rebuild = (ctx: ExtensionContext) => {
		committed = [];
		streaming = [];
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "message") {
				const { message } = entry;
				if (message.role === "assistant") committed.push(...scan(message));
				else if (message.role !== "toolResult") committed.push("break");
			} else if (entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary") {
				committed.push("break");
			}
		}
		changed();
	};

	// Running calls animate, and so does a thought being written: the head row of their group is asked to draw again.
	const animate = () => {
		const running = [...entries.values()].some((entry) => entry.startedAt !== undefined && (!entry.result || entry.partial));
		if ((running || grouping().liveHead) && !timer) {
			timer = setInterval(() => {
				frame++;
				const thinking = grouping().liveHead;
				if (thinking) entries.get(thinking)?.context?.invalidate?.();
				let any = thinking !== undefined;
				for (const entry of entries.values()) {
					if (entry.result && !entry.partial) continue;
					any = true;
					entry.context?.invalidate?.();
				}
				if (!any) {
					clearInterval(timer);
					timer = undefined;
				}
			}, 120);
			timer.unref();
		}
	};

	/** An open entry's body: the call and its result, drawn by the renderers pi would have used. */
	const body = (id: string, entry: Entry, expanded: boolean, width: number): string[] => {
		const { inner, theme, context } = entry;
		if (!theme || !context) return [];
		const lines: string[] = [];
		try {
			if (inner?.renderCall) {
				entry.innerCall = inner.renderCall(entry.args, theme, { ...context, expanded, lastComponent: entry.innerCall });
				lines.push(...entry.innerCall.render(width));
			}
			if (entry.result) {
				if (inner?.renderResult) {
					entry.innerResult = inner.renderResult(entry.result as any, { expanded, isPartial: entry.partial }, theme, { ...context, expanded, lastComponent: entry.innerResult });
					lines.push(...entry.innerResult.render(width));
				} else {
					const text = (entry.result.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
					lines.push(...wrapTextWithAnsi(theme.fg("toolOutput", text.trimEnd()), width));
				}
			}
		} catch {
			// A renderer that throws leaves the entry with its one line.
		}
		void id;
		return lines.filter((line, at) => line.trim() || (at > 0 && at < lines.length - 1));
	};

	/** The row of one tool call: the whole tree when it is the first call of its group, nothing otherwise. */
	class GroupRow implements Component {
		private rows: Row[] = [];
		constructor(
			private readonly id: string,
			private readonly theme: Theme,
		) {}

		render(width: number): string[] {
			this.rows = [];
			const group = groupOf(this.id) ?? [{ id: this.id, tool: entries.get(this.id)?.name }];
			const tools = group.filter((item): item is Exclude<Item, "break"> => typeof item !== "string" && !!item.tool);
			if (tools[0]?.id !== this.id) return [];
			const expanded = entries.get(this.id)?.context?.expanded === true;
			const calls: Call[] = [];
			for (const item of group) {
				if (typeof item === "string") continue;
				if (item.thought !== undefined) {
					if (!thoughtsInTree) continue;
					const open = openThoughts.has(item.id);
					const ms = thoughtMs(item.at, item.index ?? 0, item.index ?? 0);
					calls.push({ id: item.id, kind: "thinking", values: [], done: !item.live, failed: false, elapsedMs: ms ?? -1, open, body: open ? wrapTextWithAnsi(this.theme.fg("thinkingText", item.thought), Math.max(10, width - 2)) : [] });
					continue;
				}
				if (item.said !== undefined) {
					const open = openThoughts.has(item.id);
					calls.push({ id: item.id, kind: "said", values: [oneLine(item.said)], done: true, failed: false, elapsedMs: 0, open, body: open ? wrapTextWithAnsi(this.theme.fg("text", item.said), Math.max(10, width - 2)) : [] });
					continue;
				}
				const entry = entries.get(item.id);
				// A call pi has not drawn yet (its row comes later in this same frame).
				if (!entry) {
					calls.push({ id: item.id, elapsedMs: 0, open: false, body: [], done: false, ...describe({ name: item.tool ?? "", args: {}, done: false, isError: false, output: "" }) });
					continue;
				}
				const done = !!entry.result && !entry.partial;
				const output = (entry.result?.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
				const open = entry.open || expanded;
				calls.push({
					id: item.id,
					done,
					elapsedMs: entry.startedAt === undefined ? 0 : Date.now() - entry.startedAt,
					open,
					body: open ? body(item.id, entry, expanded, Math.max(10, width - 2)) : [],
					...describe({ name: entry.name, args: entry.args, done, isError: entry.isError, details: entry.result?.details, output }, oneLine(fallback(entry, done))),
					...(publishes(entry.name, entry.args) ? { unmarked: true, address: done && !entry.isError ? text((entry.result?.details as any)?.url) || undefined : undefined } : {}),
				});
			}
			// Colour only: the theme's italics for dim text stay out of the tree.
			const paint = { fg: (color: Parameters<Theme["fg"]>[0], text: string) => this.theme.fg(color, text).replace(/\x1b\[2?3m/g, ""), bold: (text: string) => this.theme.bold(text) };
			this.rows = draw(paint, calls, width, SPINNER[frame % SPINNER.length]!);
			return this.rows.map((row) => row.text);
		}

		handleMouse(event: TuiMouseEvent) {
			if (event.type !== "click" || event.button !== "left") return undefined;
			const ids = this.rows[event.y]?.ids ?? [];
			if (!ids.length) return undefined;
			// A merged line opens all its calls; any open one closes them all.
			const isOpen = (id: string) => openThoughts.has(id) || entries.get(id)?.open === true;
			const open = !ids.some(isOpen);
			for (const id of ids) {
				const entry = entries.get(id);
				if (entry) entry.open = open;
				else if (open) openThoughts.add(id);
				else openThoughts.delete(id);
			}
			changed();
			return { handled: true, render: true };
		}

		invalidate(): void {}
	}

	pi.registerToolRenderer((toolName, next) => {
		const inner = next();
		if (!enabled || STANDALONE.has(toolName)) return inner;
		const note = (id: string, args: any, theme: Theme, context: any): Entry => {
			let entry = entries.get(id);
			if (!entry) {
				entry = { name: toolName, args, partial: false, isError: false, open: false };
				entries.set(id, entry);
				groups = undefined;
			}
			Object.assign(entry, { args, inner, theme, context });
			if (context.executionStarted && entry.startedAt === undefined) entry.startedAt = Date.now();
			return entry;
		};
		return {
			...inner,
			renderShell: "self",
			renderCall(args, theme, context) {
				note(context.toolCallId, args, theme, context);
				animate();
				return context.lastComponent instanceof GroupRow ? context.lastComponent : new GroupRow(context.toolCallId, theme);
			},
			renderResult(result, options, theme, context) {
				const entry = note(context.toolCallId, context.args, theme, context);
				Object.assign(entry, { result, partial: options.isPartial, isError: context.isError === true });
				return new Container();
			},
		};
	});

	// With thinking hidden, a reply on its way to a tool call draws nothing itself: its thoughts and
	// remarks are in the tree. Any other reply loses only the thought rows the tree already shows.
	const prototype = (AssistantMessageComponent as any)?.prototype;
	if (typeof prototype?.render === "function") {
		const render: (width: number) => readonly string[] = (prototype[ORIGINAL_RENDER] ??= prototype.render);
		prototype.render = function (this: any, width: number): readonly string[] {
			let hide: boolean[] = [];
			try {
				const message = this.lastMessage;
				if (enabled && message && Array.isArray(message.content)) {
					if (thoughtsInTree !== (this.hideThinkingBlock === true)) {
						thoughtsInTree = !thoughtsInTree;
						groups = undefined;
					}
					const opened = [...(this.thinkingVisibilityOverrides?.values?.() ?? [])].some((hidden) => hidden === false);
					if (thoughtsInTree && !opened) {
						if (folds(message)) return [];
						const { inTree } = grouping();
						hide = thoughtRows(message).map((ids) => ids.every((id) => inTree.has(id)));
					}
				}
			} catch {
				// pi's internals changed: draw the reply as pi does.
				hide = [];
			}
			if (!enabled || width < 4) return render.call(this, width);
			// The agent's words sit one column further in, under the text of the tree's lines.
			const rows = render.call(this, width - 1).map((line: string) => {
				const marks = MARKS.exec(line)![0];
				return { marks, rest: line.slice(marks.length) };
			});
			const kept = hide.some(Boolean)
				? withoutThoughts(
						rows.map((row) => row.rest),
						(rest) => rest.startsWith(THOUGHT_MARK),
						(rest) => !rest.trim(),
						hide,
					)
				: null;
			const shown = kept ? kept.map((index) => ({ ...rows[index]! })) : rows;
			if (kept?.length) {
				// The marks of a row that went stay: the reply still starts and ends where it did.
				const first = kept[0]!;
				const last = kept.at(-1)!;
				shown[0]!.marks = rows.slice(0, first).map((row) => row.marks).join("") + shown[0]!.marks;
				shown.at(-1)!.marks = rows.slice(last + 1).map((row) => row.marks).join("") + shown.at(-1)!.marks;
			}
			// A thought line starts at the edge, like the tree's bullets.
			return shown.map(({ marks, rest }) => (!rest || rest.startsWith(THOUGHT_MARK) ? marks + rest : `${marks} ${rest}`));
		};
	}

	pi.on("session_start", (_event, ctx) => {
		// thinking.ts keeps thoughts closed by default; the reply's own rows correct this if I open them all.
		thoughtsInTree = true;
		entries.clear();
		openThoughts.clear();
		rebuild(ctx);
	});
	pi.on("session_tree", (_event, ctx) => rebuild(ctx));
	pi.on("session_compact", (_event, ctx) => rebuild(ctx));
	pi.on("message_update", (event) => {
		if (event.message.role !== "assistant") return;
		const shape = (items: Item[]) => items.map((item) => (item === "break" ? "|" : `${item.id}${item.live ? "*" : ""}`)).join(" ");
		const before = shape(streaming);
		streaming = scan(event.message, true);
		if (shape(streaming) !== before) changed();
		animate();
	});
	pi.on("message_end", (event) => {
		const { message } = event;
		if (message.role === "toolResult") return;
		committed.push(...(message.role === "assistant" ? scan(message) : ["break" as const]));
		streaming = [];
		changed();
	});
	pi.on("session_shutdown", () => clearInterval(timer));

	pi.registerCommand("grouped", {
		description: "Toggle the grouped tool tree: consecutive tool calls as one tree, or pi's own row per call",
		handler: async (_args, ctx) => {
			enabled = !enabled;
			writeFileSync(STATE_FILE, `${JSON.stringify({ enabled })}\n`);
			ctx.ui.notify(enabled ? "Grouped tool tree on, for the calls from here on" : "Grouped tool tree off, for the calls from here on", "info");
		},
	});
}
