/**
 * Grouped - consecutive tool calls drawn as one tree instead of one box each.
 *
 *   ●  6 tool calls · 1 failed
 *   ├─ Searched cache_warm
 *   ├─ Read interactive-mode.js, fork_picker.zig, sessions.zig
 *   ├─ Thought
 *   ├─ Edited src/session.zig +58 / -18
 *   └─ Exited 1 zig fmt, zig build test
 *
 * A turn is one group: everything the agent does between my message and its
 * answer, in order. Its thoughts are lines of the tree; pi's own rows for those
 * are left out. What it says on the way breaks the tree: the words are drawn in
 * full, as pi draws them, and a new tree starts below. Neighbouring
 * calls of one kind share a line. While work is running the count previews just
 * the current step. Chats and compactions separate batches. Click the count,
 * then a step to inspect it. Ctrl+O opens every tool, including scripts.
 *
 * ask_user, figure and codemode end a group. A todo update only does so on error. A
 * published artifact is a centered block that opens that version. With
 * every thought shown in full (ctrl+t), thoughts stay where pi draws them.
 *
 * /grouped turns it off and on (remembered in <agent dir>/grouped.json); the
 * calls already on screen keep the look they were drawn with.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AssistantMessageComponent, CustomMessageComponent, type ExtensionAPI, type ExtensionContext, getAgentDir, type Theme, ToolExecutionComponent, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { type Component, Container, foregroundAnsi, mixColors, type TuiMouseEvent, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { label as chatLabel } from "./lib/chat-act.ts";
import { codemode, trackScriptImages } from "./lib/codemode.ts";
import { OPEN_ARTIFACT } from "./lib/status-line.ts";
import { SKIP_MARK } from "./lib/reader.ts";
import { liveTheme } from "./lib/live.ts";
import { CHAT_VISIBLE } from "./lib/status-line.ts";
import { ACTIVITY, type Attach, type Call, chatId, describe, draw, folds, groupItems, type Groups, type Item, type Notice, oneLine, type Paint, type Row, scan, STANDALONE, thoughtRows, visibleTodoError, withoutThoughts } from "./lib/grouped.ts";
import { elapsed, THOUGHT_MARK, thoughtMs } from "./lib/thoughts.ts";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ORIGINAL_RENDER = Symbol.for("pi-config.grouped.render");
const ORIGINAL_MOUSE = Symbol.for("pi-config.grouped.mouse");
// The marks pi puts before a row so a terminal knows where a reply starts and ends.
const MARKS = /^(?:\x1b\]133;[A-Z][^\x07]*\x07)*/;

const GROUP_IMAGES = Symbol.for("pi-config.grouped.images");
const ORIGINAL_DISPLAY = Symbol.for("pi-config.grouped.tool-display");

class GroupResult extends Container {
	[GROUP_IMAGES]: Component[] = [];
}

/** Pi appends images outside even a self-rendered tool. Lend its native image components to the tree. */
function routeGroupedImages(): void {
	const host = ToolExecutionComponent.prototype as any;
	if (host[ORIGINAL_DISPLAY] || typeof host.updateDisplay !== "function") return;
	const update = host[ORIGINAL_DISPLAY] = host.updateDisplay;
	host.updateDisplay = function (this: any) {
		// Give Pi its previous images back for cache reuse, invalidation and removal.
		const previous = this.resultRendererComponent?.[GROUP_IMAGES];
		if (previous?.length) this.imageComponents = previous;
		update.call(this);
		const slot = this.resultRendererComponent;
		if (slot?.[GROUP_IMAGES] && Array.isArray(this.imageComponents)) {
			slot[GROUP_IMAGES] = this.imageComponents;
			this.imageComponents = [];
		}
	};
}

/** What is known about one tool call's row. */
interface Entry {
	revision: number;
	name: string;
	args: any;
	result?: { content?: { type: string; text?: string }[]; details?: unknown };
	partial: boolean;
	isError: boolean;
	startedAt?: number;
	endedAt?: number;
	/** Opened by a click. */
	open: boolean;
	/** pi's own renderers for this tool, used for the body of an open entry. */
	inner?: ToolRenderers;
	theme?: Theme;
	context?: any;
	innerCall?: Component;
	innerResult?: Component;
	imageSlot?: GroupResult;
	notice?: Notice;
	component?: Component;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

function subagentLabel(args: any, details: any, done: boolean): string {
	const name = text(args?.agent);
	switch (args?.action ?? "message") {
		case "help":
			return "Read subagent help";
		case "dispatch":
			return `${done ? "Dispatched" : "Dispatching"} ${Array.isArray(args.workers) ? args.workers.map((w: { agent?: string }) => w?.agent).join(", ") : "workers"}`;
		case "message":
			return `Messaged ${name}  ${text(args?.message).trim().split("\n")[0]}`;
		case "wait": {
			const agents = Array.isArray(details?.agents) ? details.agents.filter((agent: unknown) => typeof agent === "string") : [];
			return `${done ? "Waited" : "Waiting"} for ${name || agents.join(", ") || "subagents"}`;
		}
		case "list":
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
	if (name === "chat") {
		if (args?.action === "help") return "Read chat help";
		// Invalid calls still reach the renderer, before or without schema validation.
		return chatLabel({ ...args, text: text(args?.text), to: Array.isArray(args?.to) ? args.to.filter((v: unknown) => typeof v === "string") : [] });
	}
	if (name === "subagent") return subagentLabel(args, details, done);
	if (name === "artifact") return artifactLabel(args, details, done && !entry.isError);
	const first = Object.values(args ?? {}).find((value) => typeof value === "string" && value.length > 0) as string | undefined;
	return first ? `${name} ${first.split("\n")[0]}` : name;
}

export default function (pi: ExtensionAPI) {
	routeGroupedImages();
	trackScriptImages(pi);
	const STATE_FILE = join(getAgentDir(), "grouped.json");
	let enabled = true;
	try {
		enabled = JSON.parse(readFileSync(STATE_FILE, "utf8")).enabled !== false;
	} catch {
		// No file yet: on.
	}

	const entries = new Map<string, Entry>();
	const openThoughts = new Set<string>();
	const branches = new Map<string, Set<string>>();
	let task: string | undefined;
	const noteTodo = (message: { toolName: string; details?: unknown }) => {
		if (message.toolName !== "todo") return;
		const tasks = (message.details as { tasks?: { status: string; activeForm?: string }[] })?.tasks;
		if (Array.isArray(tasks)) task = oneLine(text(tasks.find(t => t.status === "in_progress")?.activeForm));
	};
	/** Finished messages, then the reply being streamed. */
	let committed: Item[] = [];
	let streaming: Item[] = [];
	/** Thoughts are lines of the tree while pi hides thinking blocks. */
	let thoughtsInTree = false;
	/** Which items share a tree, rebuilt when the items change. */
	let groups: Groups | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	const running = new Set<string>();
	const interrupted = new Set<string>();
	const interrupt = (entry: Entry) => {
		entry.result = { ...entry.result, content: [...entry.result?.content ?? [], { type: "text", text: "Operation interrupted" }] };
		entry.partial = false;
		entry.isError = true;
		entry.revision = ++revision;
	};
	let covered = false;
	let boundary = 0;
	let compacting: string | undefined;
	let compactions = 0;
	const pause = () => {
		clearInterval(timer);
		timer = undefined;
	};
	const stopAnimation = () => {
		pause();
		running.clear();
	};

	const grouping = (): Groups => (groups ??= groupItems([...committed, ...streaming].map(item =>
		item !== "break" && item.notice && !entries.has(item.id) ? "break" : item), thoughtsInTree));
	const noticeItem = (id: string, kind: Notice): Item => ({ id, tool: kind, notice: true });

	/** The transcript as it is stored: after a resume, a fork, or a jump in the tree. */
	const rebuild = (ctx: ExtensionContext, compacted = false) => {
		stopAnimation();
		interrupted.clear();
		if (!compacted) {
			entries.clear();
			openThoughts.clear();
			branches.clear();
		}
		committed = [];
		streaming = [];
		task = undefined;
		// The model sees the summary first. Pi puts a newly completed one after
		// the retained messages on screen. Never build a tree under an omitted head.
		if (compacting) { entries.delete(compacting); compacting = undefined; }
		const context = ctx.sessionManager.buildContextEntries?.() ?? ctx.sessionManager.getBranch();
		const shown = compacted && context[0]?.type === "compaction" ? [...context.slice(1), context[0]] : context;
		for (const entry of shown) {
			if (entry.type === "message") {
				const { message } = entry;
				if (message.role === "toolResult") {
					noteTodo(message);
					interrupted.delete(message.toolCallId);
				}
				if (message.role === "assistant") {
					const items = scan(message);
					for (const item of items) if (item !== "break" && item.tool) interrupted.add(item.id);
					if (enabled) committed.push(...items);
				} else if (message.role !== "toolResult" || visibleTodoError(message)) committed.push("break");
			} else if (enabled && entry.type === "custom_message" && entry.customType === "chat" && entry.display) {
				committed.push(noticeItem(chatId(entry), "chat"));
			} else if (enabled && entry.type === "compaction") {
				committed.push(noticeItem(`compaction:${entry.id}`, "compaction"));
			} else if (entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary") {
				committed.push("break");
			}
		}
		if (!compacted) committed.push("break"); // Replayed trees aren't still growing.
		groups = undefined;
	};

	// Only the first tool draws its group. Several parallel calls (and live thinking)
	// can share that row, even when the first call itself has already finished.
	const animate = () => {
		if (covered || timer || (!running.size && !grouping().liveHead)) return;
		timer = setInterval(() => {
			const { liveHead, byTool } = grouping();
			if (!running.size && !liveHead) return stopAnimation();
			const heads = new Set<string>();
			if (liveHead) heads.add(liveHead);
			for (const id of running) heads.add(byTool.get(id)?.find(item => item.tool)?.id ?? id);
			for (const head of heads) {
				const entry = entries.get(head);
				const context = entry?.notice ? byTool.get(head)?.map(item => entries.get(item.id)?.context).find(c => c?.invalidate) : entry?.context;
				context?.invalidate?.();
			}
		}, 120);
		timer.unref();
	};
	pi.events.on(CHAT_VISIBLE, visible => {
		covered = visible === true;
		if (covered) pause();
		else animate();
	});

	/** An open entry's body: the call and its result, drawn by the renderers pi would have used. */
	const body = (entry: Entry, expanded: boolean, width: number): string[] => {
		const { inner, theme, context } = entry;
		if (!theme || !context) return [];
		const lines: string[] = [];
		try {
			// Pi's edit result fills in the diff on the call component. Build both before drawing either.
			entry.innerCall = inner?.renderCall?.(entry.args, theme, { ...context, expanded, lastComponent: entry.innerCall });
			entry.innerResult = entry.result && inner?.renderResult?.(entry.result as any, { expanded, isPartial: entry.partial }, theme, { ...context, isError: entry.isError, expanded, lastComponent: entry.innerResult });
			if (entry.innerCall) lines.push(...entry.innerCall.render(width));
			if (entry.innerResult) lines.push(...entry.innerResult.render(width));
			else if (entry.result) {
				const text = (entry.result.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
				lines.push(...wrapTextWithAnsi(theme.fg("toolOutput", text.trimEnd()), width));
			}
		} catch {
			// A renderer that throws leaves the entry with its one line.
		}
		const rows = lines.filter((line, at) => line.trim() || (at > 0 && at < lines.length - 1));
		// Blank image rows reserve terminal cells; keep them out of the text trimming above.
		for (const image of entry.imageSlot?.[GROUP_IMAGES] ?? []) rows.push(...image.render(width));
		return rows;
	};

	// Pi visits every tool on each keystroke. Only the head draws, but any member can change its output.
	let revision = 0;

	/** The row of one tool call: the whole tree when it is the first call of its group, nothing otherwise. */
	class GroupRow implements Component {
		private rows: Row[] = [];
		private branches = new Set<string>();
		private growing = false;
		private fadeUntil = 0;
		private frame?: ReturnType<typeof setTimeout>;
		private cached?: { width: number; items: Item[]; finished: boolean; thoughtsInTree: boolean; revision: number; lines: string[] };
		private readonly id: string;
		private readonly theme: Theme;
		constructor(id: string, theme: Theme) {
			this.id = id;
			this.theme = theme;
		}

		render(width: number): string[] {
			const { byTool, thoughtHeads, tail } = grouping();
			const group = byTool.get(this.id) ?? thoughtHeads.get(this.id) ?? [{ id: this.id, tool: entries.get(this.id)?.name }];
			if ((group.find((item) => item.tool) ?? group[0])?.id !== this.id) {
				this.cached = undefined;
				return this.rows = [];
			}
			// Regrouping a streaming tail makes new arrays, but keeps the finished items themselves.
			const finished = group !== tail;
			const cached = this.cached;
			if (cached?.width === width && cached.finished === finished && cached.thoughtsInTree === thoughtsInTree && cached.items.length === group.length &&
				group.every((item, i) => item === cached.items[i] && (entries.get(item.id)?.revision ?? 0) <= cached.revision)) return cached.lines;
			this.cached = undefined;
			const head = entries.get(this.id);
			const expanded = head?.context?.expanded === true;
			const showSteps = !thoughtsInTree && group.some(item => item.thought !== undefined);
			const root = group[0]!.id;
			this.branches = branches.get(root) ?? new Set();
			branches.set(root, this.branches);
			const script = head?.name === "codemode";
			const calls: Call[] = [];
			for (const item of script ? [] : group) {
				if (item.thought !== undefined) {
					if (!thoughtsInTree) continue;
					const open = openThoughts.has(item.id);
					const ms = thoughtMs(item.at, item.index ?? 0, item.index ?? 0);
					calls.push({ id: item.id, kind: "thinking", values: [], done: !item.live, failed: false, elapsedMs: ms ?? -1, open, body: [],
						detailsAt: room => wrapTextWithAnsi(this.theme.fg("thinkingText", item.thought!), room) });
					continue;
				}
				const entry = entries.get(item.id);
				// A call pi has not drawn yet (its row comes later in this same frame).
				if (!entry) {
					calls.push({ id: item.id, elapsedMs: 0, open: false, body: [], done: false, ...describe({ name: item.tool ?? "", args: {}, done: false, waiting: true, isError: false, output: "" }) });
					continue;
				}
				if (entry.notice) {
					calls.push({ id: item.id, kind: "other", values: [], notice: entry.notice, component: entry.component,
						done: !entry.partial, failed: entry.isError, elapsedMs: 0, open: false, body: [] });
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
					body: [], detailsAt: room => body(entry, expanded || entry.name === "bash", room),
					...describe({ name: entry.name, args: entry.args, done, waiting: !done && entry.context?.executionStarted === false, isError: entry.isError, details: entry.result?.details, output }, oneLine(fallback(entry, done))),
				});
			}
			const spinner = SPINNER[Math.floor(Date.now() / 120) % SPINNER.length]!;
			const done = script ? !!head.result && !head.partial : calls.every(call => call.done);
			// Start on the boundary event, never when scrolling back to an old group.
			const active = script ? !done && head.startedAt !== undefined : group === tail;
			if (this.growing && !active) this.fadeUntil = (script ? head.endedAt ?? 0 : boundary) + 160;
			this.growing = active && !covered && !expanded && thoughtsInTree;
			if (covered || expanded || !thoughtsInTree || this.branches.has("root") || head?.isError || calls.some(c => c.failed || c.standalone)) this.fadeUntil = 0;
			const fade = done && head && this.theme.colors ? Math.max(0, this.fadeUntil - Date.now()) / 160 : 0;
			// Colour only: the theme's italics for dim text stay out of the tree.
			const theme = this.theme;
			const paint: Paint = { fg: (color, text) => theme.fg(color, text).replace(/\x1b\[2?3m/g, ""), bold: text => theme.bold(text) };
			const mix = (from: keyof Theme["colors"], to: keyof Theme["colors"], t: number, text: string) => foregroundAnsi(mixColors(theme.colors[from], theme.colors[to], t, "srgb"), theme.getColorMode()) + text + "\x1b[39m";
			if (theme.colors && !done) paint.highlight = (text, amount) => mix("text", "accent", amount, text);
			if (fade && head) {
				paint.finish = (color, text) => mix(color, "success", fade * 0.55, text);
				if (!script) paint.fg = (color, text) => color === "success" ? theme.fg(color, text) : mix(color, "border", 1 - fade * 0.8, text);
				this.frame ??= setTimeout(() => {
					this.frame = undefined;
					if (!covered && entries.get(this.id) === head) head.context?.invalidate?.();
				}, 40).unref();
			}
			this.rows = script ? codemode(paint, {
				code: text(head.args?.code), result: head.result, images: head.imageSlot?.[GROUP_IMAGES] ?? [],
				done, failed: head.isError, expanded, branches: this.branches,
				elapsedMs: head.context?.durationMs ?? (head.startedAt === undefined ? undefined : (head.endedAt ?? Date.now()) - head.startedAt),
			}, width, spinner) : draw(paint, calls, width, { finished: finished && !fade, expanded: expanded || showSteps, branches: this.branches, task });
			const lines = this.rows.map((row) => (row.body ? row.text : SKIP_MARK + row.text));
			if (done && !fade) this.cached = { width, items: group, finished, thoughtsInTree, revision, lines };
			return lines;
		}

		handleMouse(event: TuiMouseEvent) {
			if (event.type !== "click" || event.button !== "left") return undefined;
			const row = this.rows[event.y];
			if (!row) return undefined;
			if (row.artifact) {
				const { id, version, x, width } = row.artifact;
				if (event.x >= x && event.x < x + width) pi.events.emit(OPEN_ARTIFACT, { id, version });
				return { handled: true };
			}
			// Consume clicks on forced-open headers too: Pi's outer region would toggle the whole tool.
			if (row.branch) {
				if (entries.get(this.id)?.context?.expanded) return { handled: true };
				if (!this.branches.delete(row.branch)) this.branches.add(row.branch);
				this.invalidate();
				return { handled: true, render: true };
			}
			if (row.notice) {
				const { id, x, y, width, height } = row.notice;
				if (y === 0 && entries.get(this.id)?.context?.expanded) return { handled: true };
				const component = entries.get(id)?.component;
				const revealed = row.preview && component && component.render(width).length > 1;
				if (row.preview || y === 0) this.branches.add("root");
				if (!revealed) component?.handleMouse?.({ ...event, x: (event.x ?? 0) - x, y, width, height });
				this.invalidate();
				return { handled: true, render: true };
			}
			const ids = row.ids ?? [];
			if (!ids.length || (entries.get(this.id)?.context?.expanded && entries.has(ids[0]!))) return { handled: true };
			if (row.batch) { this.branches.add("root"); this.branches.add(row.batch); }
			// Merged rows split into individual calls once open.
			const isOpen = (id: string) => openThoughts.has(id) || entries.get(id)?.open === true;
			const open = row.preview || !ids.some(isOpen);
			for (const id of ids) {
				const entry = entries.get(id);
				if (entry) entry.open = open;
				else if (open) openThoughts.add(id);
				else openThoughts.delete(id);
			}
			this.invalidate();
			groups = undefined;
			return { handled: true, render: true };
		}

		invalidate(): void {
			this.cached = undefined;
			const entry = entries.get(this.id);
			if (entry) entry.revision = ++revision;
		}
	}

	// Pi gives every custom message a leading spacer, even if its renderer
	// returned no rows. A notice drawn higher up must leave no blank line here.
	const custom = CustomMessageComponent?.prototype as any;
	if (custom?.render) {
		const render = custom[ORIGINAL_RENDER] ??= custom.render;
		custom.render = function (width: number) {
			const lines = render.call(this, width);
			return this.customComponent instanceof GroupRow && lines.length === 1 && !lines[0].trim() ? [] : lines;
		};
	}

	const attach: Attach = (id, kind, component, theme, expanded) => {
		if (!enabled) return;
		entries.set(id, { revision: ++revision, name: kind, args: {}, open: false, partial: false, isError: false,
			notice: kind, component, context: { expanded } });
		groups = undefined;
		return new GroupRow(id, theme);
	};

	pi.registerToolRenderer((toolName, next) => {
		const inner = next();
		if (toolName !== "codemode" && (!enabled || STANDALONE.has(toolName))) return inner;
		const note = (id: string, args: any, theme: Theme, context: any): Entry => {
			let entry = entries.get(id);
			if (!entry) {
				entry = { revision: 0, name: toolName, args, partial: false, isError: false, open: false };
				if (interrupted.delete(id)) interrupt(entry);
				entries.set(id, entry);
				groups = undefined;
			}
			Object.assign(entry, { args, inner, theme, context, revision: ++revision });
			if (context.executionStarted && entry.startedAt === undefined) entry.startedAt = Date.now();
			return entry;
		};
		return {
			...inner,
			renderShell: "self",
			renderCall(args, theme, context) {
				const entry = note(context.toolCallId, args, theme, context);
				if (context.executionStarted !== undefined && (!entry.result || entry.partial)) {
					running.add(context.toolCallId);
					animate();
				}
				return context.lastComponent instanceof GroupRow ? context.lastComponent : new GroupRow(context.toolCallId, theme);
			},
			renderResult(result, options, theme, context) {
				const entry = note(context.toolCallId, context.args, theme, context);
				Object.assign(entry, { result, partial: options.isPartial, isError: context.isError === true });
				if (!options.isPartial) {
					running.delete(context.toolCallId);
					entry.endedAt ??= Date.now();
				}
				entry.imageSlot = context.lastComponent instanceof GroupResult ? context.lastComponent : new GroupResult();
				return entry.imageSlot;
			},
		};
	});

	// With thinking hidden, a reply with no words on its way to a tool call draws nothing itself: its
	// thoughts are in the tree. Any other reply loses only the thought rows the tree already shows.
	const prototype = (AssistantMessageComponent as any)?.prototype;
	if (typeof prototype?.render === "function") {
		const render: (width: number) => readonly string[] = (prototype[ORIGINAL_RENDER] ??= prototype.render);
		type Hit = number | { tree: GroupRow; y: number };
		const hitRows = new WeakMap<object, { kept: Hit[]; height: number }>();
		const mouse = prototype[ORIGINAL_MOUSE] ??= prototype.handleMouse;
		prototype.handleMouse = function (this: any, event: TuiMouseEvent) {
			const hit = hitRows.get(this);
			const target = hit?.kept[event.y];
			if (typeof target === "object") return target.tree.handleMouse({ ...event, y: target.y });
			return mouse?.call(this, hit ? { ...event, y: target ?? -1, height: hit.height } : event);
		};
		prototype.render = function (this: any, width: number): readonly string[] {
			hitRows.delete(this);
			let hide: boolean[] = [];
			let heads: (string | undefined)[] = [];
			let pendingHead = false;
			try {
				const message = this.lastMessage;
				if (message && Array.isArray(message.content)) {
					if (thoughtsInTree !== (this.hideThinkingBlock === true)) {
						thoughtsInTree = !thoughtsInTree;
						groups = undefined;
					}
					const opened = [...(this.thinkingVisibilityOverrides?.values?.() ?? [])].some((hidden) => hidden === false);
					if (thoughtsInTree && !opened) {
						const { byTool, inTree, thoughtHeads } = grouping();
						if (folds(message, byTool)) return [];
						const runs = thoughtRows(message);
						heads = runs.map(ids => ids.find(id => thoughtHeads.has(id)));
						hide = runs.map((ids, i) => !heads[i] && ids.every(id => inTree.has(id)));
						// At thinking_start Pi has not made a native row yet: anchor the tree before the first delta.
						const tail = message.content.at(-1);
						if (this.isStreaming && tail?.type === "thinking" && !tail.thinking?.trim()) {
							const id = `thought:${message.timestamp}:${message.content.length - 1}`;
							if (thoughtHeads.has(id)) { pendingHead = true; heads.push(id); hide.push(false); }
						}
					}
				}
			} catch {
				// pi's internals changed: draw the reply as pi does.
				hide = [];
			}
			const native = render.call(this, width);
			if (!hide.some(Boolean) && !heads.some(Boolean)) return native;
			const rows = native.map((line: string) => {
				const marks = MARKS.exec(line)![0];
				return { marks, rest: line.slice(marks.length) };
			});
			if (pendingHead) {
				if (!rows.length) rows.push({ marks: "", rest: "" }); // Match Pi's leading spacer when the first delta arrives.
				rows.push({ marks: "", rest: THOUGHT_MARK });
			}
			const kept = withoutThoughts(rows.map(row => row.rest), rest => rest.startsWith(THOUGHT_MARK), rest => !rest.trim(), hide);
			if (!kept) return native;
			const hits: Hit[] = [];
			const theme = liveTheme();
			let run = 0;
			const treeAt = rows.map(row => row.rest.startsWith(THOUGHT_MARK) ? heads[run++] : undefined);
			const shown = kept.flatMap(index => {
				const head = treeAt[index];
				if (!head || !theme) { hits.push(index); return [{ ...rows[index]! }]; }
				const tree = new GroupRow(head, theme);
				return tree.render(width).map((rest, y) => {
					hits.push({ tree, y });
					return { marks: y === 0 ? rows[index]!.marks : "", rest };
				});
			});
			hitRows.set(this, { kept: hits, height: native.length });
			if (kept.length) {
				// The marks of a row that went stay: the reply still starts and ends where it did.
				const first = kept[0]!;
				const last = kept.at(-1)!;
				shown[0]!.marks = rows.slice(0, first).map((row) => row.marks).join("") + shown[0]!.marks;
				shown.at(-1)!.marks = rows.slice(last + 1).map((row) => row.marks).join("") + shown.at(-1)!.marks;
			}
			return shown.map(({ marks, rest }) => marks + rest);
		};
	}

	pi.on("session_start", (_event, ctx) => {
		// thinking.ts keeps thoughts closed by default; the reply's own rows correct this if I open them all.
		thoughtsInTree = true;
		(globalThis as any)[ACTIVITY] = attach;
		rebuild(ctx);
	});
	pi.on("session_tree", (_event, ctx) => rebuild(ctx));
	// Pi owns the status indicator and cancellation. An existing activity tree
	// also shows the in-flight step until Pi replaces the retained transcript.
	const reasonLabel = (reason: string) => reason === "threshold" || reason === "overflow" ? ` · ${reason}` : "";
	pi.on("session_before_compact", (event, ctx) => {
		if (!enabled || compacting || !grouping().tail?.some(item => item.tool && entries.has(item.id))) return;
		const id = compacting = `compacting:${++compactions}`;
		const start = Date.now(), theme = ctx.ui.theme;
		const entry: Entry = { revision: ++revision, name: "compaction", notice: "compaction", args: {}, open: false, partial: true, isError: false };
		entry.component = { invalidate() {}, render: () => [theme.fg("accent", " ≡  ") + "Compacting context" + reasonLabel(event.reason),
			theme.fg("dim", ` └─ Summarizing conversation · ${elapsed(Date.now() - start)}`)] };
		entries.set(id, entry);
		committed.push(noticeItem(id, "compaction"));
		groups = undefined;
		running.add(id);
		animate();
	});
	pi.on("session_compact_failed", event => {
		if (!compacting) return;
		const entry = entries.get(compacting);
		running.delete(compacting);
		compacting = undefined;
		if (!entry) return;
		entry.revision = ++revision;
		entry.partial = false;
		entry.isError = !event.aborted;
		const label = event.aborted ? "Compaction cancelled" : "Compaction failed";
		const error = !event.aborted && event.errorMessage;
		entry.component = { invalidate() {}, render: width => [` ≡  ${label}${reasonLabel(event.reason)}`,
			...(error ? wrapTextWithAnsi(error, Math.max(1, width - 1)).map(line => ` ${line}`) : [])] };
	});
	pi.on("session_compact", (_event, ctx) => rebuild(ctx, true));
	pi.on("message_update", (event) => {
		if (!enabled || event.message.role !== "assistant") return;
		const shape = (items: Item[]) => items.map((item) => (item === "break" ? "|" : `${item.id}${item.live ? "*" : ""}`)).join(" ");
		const before = shape(streaming);
		streaming = scan(event.message, event.assistantMessageEvent.type !== "thinking_end");
		// Pi already schedules a frame for message changes. Recompute the grouping on
		// that frame instead of re-running every historical tool's renderer.
		const changed = shape(streaming) !== before;
		if (changed && streaming.includes("break")) boundary = Date.now();
		if (changed || streaming.some(item => item !== "break" && openThoughts.has(item.id))) groups = undefined;
		animate();
	});
	pi.on("message_end", (event) => {
		const { message } = event;
		if (message.role === "toolResult") {
			noteTodo(message);
			if (!visibleTodoError(message)) return;
		}
		const items = enabled && message.role === "assistant" ? scan(message) :
			enabled && message.role === "custom" && message.customType === "chat" && message.display ? [noticeItem(chatId(message), "chat")] : ["break" as const];
		if (items.includes("break")) boundary = Date.now();
		committed.push(...items);
		streaming = [];
		groups = undefined;
	});
	pi.on("agent_settled", () => {
		for (const id of running) {
			const entry = entries.get(id);
			if (!entry || entry.notice) continue;
			interrupt(entry);
			running.delete(id);
		}
		if (!running.size) pause();
		streaming = [];
		if (committed.at(-1) !== "break") {
			boundary = Date.now();
			committed.push("break");
		}
		groups = undefined;
	});
	pi.on("session_shutdown", () => {
		stopAnimation();
		if ((globalThis as any)[ACTIVITY] === attach) delete (globalThis as any)[ACTIVITY];
	});

	pi.registerCommand("grouped", {
		description: "Toggle the grouped tool tree: consecutive tool calls as one tree, or pi's own row per call",
		handler: async (_args, ctx) => {
			enabled = !enabled;
			// A native tool row drawn while grouping is off cannot host a later tree.
			committed.push("break");
			groups = undefined;
			writeFileSync(STATE_FILE, `${JSON.stringify({ enabled })}\n`);
			ctx.ui.notify(enabled ? "Grouped tool tree on, for the calls from here on" : "Grouped tool tree off, for the calls from here on", "info");
		},
	});
}
