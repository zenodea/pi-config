/** Prepare one native Pi summary ahead of time. Only Pi decides when to replace history. */
import { getCurrentSystemMessage, PI_ATTRIBUTION } from "@earendil-works/pi-ai";
import {
	buildSessionProjection, compact, CompactionSummaryMessageComponent, estimateTokens, findCutPoint, getLatestCompactionEntry, SettingsManager, VERSION,
	type CompactionEntry, type CompactionResult, type ExtensionAPI, type ExtensionContext, type FileOperations,
	type SessionBeforeCompactEvent, type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Marked, MouseRegion, stripTerminalSequences, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { activity } from "./lib/grouped.ts";
import { liveTheme } from "./lib/live.ts";

type Preparation = SessionBeforeCompactEvent["preparation"];
type Model = NonNullable<ExtensionContext["model"]>;
const START = 0.9; // Fraction of the effective auto-compaction threshold, not the full window.
const INLINE_READS = 15; // Only the automatic file inventory, never prose or modified files.

// Pi appends the same focus to history and (when split) turn-prefix requests.
const HANDOFF = `Rewrite the checkpoint as current state, not a chronology. Preserve every still-relevant fact, not the previous wording or completed-task list. Prefer the latest evidence. Collapse finished work into outcomes and drop superseded details, repeated observations and recoverable logs.
Keep the active goal, exact user constraints and unanswered requests, decisions and reasons, critical paths and symbols, verified results vs untested claims, unresolved failures, risks, owners and next steps. Include precise references for recovering details.
Aim for 2–4k tokens total, less for simple work. For a split turn aim for about 2k for history and 1k for the ongoing request's prefix. Use more when necessary; never omit an essential fact to fit.`;

function enabled(config: ReturnType<ExtensionAPI["getSettings"]>) {
	return (config as { backgroundCompaction?: boolean }).backgroundCompaction !== false && config.compaction?.enabled !== false;
}

// Pi exports the cut-point and summary functions, but not prepareCompaction. Use the
// projected messages, never the raw text of omitted/replaced entries. Keep tool pairs intact.
function prepare(branch: SessionEntry[], model: Model, settings: Preparation["settings"], tokensBefore: number): Preparation | undefined {
	const projection = buildSessionProjection(branch);
	const last = projection.messages.findLast(m => m.role === "assistant");
	if (!last || last.provider !== model.provider || last.model !== model.id || last.api !== model.api ||
		(last.stopReason !== "stop" && last.stopReason !== "toolUse")) return;
	const previous = projection.entries[0]?.sourceEntry;
	const entries = projection.entries.flatMap(({ sourceEntry, messages }) =>
		sourceEntry.type === "compaction" ? [] : messages.filter(m => m.role !== "system").map(message => ({
			type: "message" as const, id: sourceEntry.id, parentId: sourceEntry.parentId, timestamp: sourceEntry.timestamp, message,
		})));
	const { firstKeptEntryIndex: cut, isSplitTurn, turnStartIndex } = findCutPoint(entries, 0, entries.length, settings.keepRecentTokens);
	if (!cut || !entries[cut]) return;
	const messages = entries.slice(0, cut).map(e => e.message);
	const fileOps: FileOperations = { read: new Set(), edited: new Set(), written: new Set() };
	if (previous?.type === "compaction") {
		const details = previous.details as { readFiles?: string[]; modifiedFiles?: string[]; background?: boolean } | undefined;
		if (!previous.fromHook || details?.background) {
			for (const path of details?.readFiles ?? []) fileOps.read.add(path);
			for (const path of details?.modifiedFiles ?? []) fileOps.edited.add(path);
		}
	}
	for (const message of messages) {
		const calls = message.role === "toolResult" ? message.nestedCalls?.calls :
			message.role === "assistant" ? message.content.filter(b => b.type === "toolCall") : [];
		for (const call of calls ?? []) {
			const path = call.arguments?.path;
			if (typeof path !== "string" || !path) continue;
			if (call.name === "read") {
				fileOps.read.delete(path); // Move a re-read file to the recent end.
				fileOps.read.add(path);
			}
			if (call.name === "write") fileOps.written.add(path);
			if (call.name === "edit") fileOps.edited.add(path);
		}
	}
	return {
		settings, tokensBefore, firstKeptEntryId: entries[cut].id, isSplitTurn, fileOps,
		previousSummary: previous?.type === "compaction" ? previous.summary : undefined,
		messagesToSummarize: isSplitTurn ? messages.slice(0, turnStartIndex) : messages,
		turnPrefixMessages: isSplitTurn ? messages.slice(turnStartIndex) : [],
	};
}

// Include the live system prompt and tools, including changes made since the draft began.
function estimateDraft(branch: SessionEntry[], result: CompactionResult, live: Preparation) {
	const { entries, messages } = buildSessionProjection(branch);
	const cut = entries.findIndex(e => e.sourceEntry.id === result.firstKeptEntryId);
	if (cut < 0 || cut > entries.findIndex(e => e.sourceEntry.id === live.firstKeptEntryId)) return;
	const system = getCurrentSystemMessage(messages);
	let size = estimateTokens({ role: "compactionSummary", summary: result.summary, tokensBefore: live.tokensBefore, timestamp: 0 });
	if (system) size += estimateTokens(system);
	for (const entry of entries.slice(cut)) {
		for (const message of entry.messages) if (message.role !== "system") size += estimateTokens(message);
	}
	return size;
}

function shortCount(n: number) {
	if (n < 1000) return String(n);
	const unit = n < 1_000_000 ? 1000 : 1_000_000;
	return (n / unit).toFixed(n < 10 * unit ? 1 : 0) + (unit === 1000 ? "k" : "M");
}

// Use Markdown blocks so examples in code fences never become disclosure rows.
function sections(summary: string) {
	const parts = [];
	let title: string | undefined;
	let body = "", turn = false, files = false;
	for (const token of new Marked().lexer(summary)) {
		const raw = token.raw.trim();
		const split = token.type === "paragraph" && raw === "**Turn Context (split turn):**";
		const inventory = token.type === "html" && /^<(read|modified)-files>\n/.test(raw);
		const heading = !turn && token.type === "heading" && token.depth <= 2 && token.text;
		if (!files && (split || inventory || heading)) {
			if (split) body = body.trimEnd().replace(/\n---$/, "");
			if (title || body.trim()) parts.push({ title: title ?? "Summary", body: body.trim(), files });
			title = heading || (split ? "Turn context" : "Files");
			turn ||= split;
			files = inventory;
			body = "";
			if (!files) continue;
		}
		body += token.raw;
	}
	parts.push({ title: title ?? "Summary", body: body.trim(), files });
	return parts;
}

const ORIGINAL = Symbol.for("pi-config.compaction.updateDisplay");
const OPEN = Symbol.for("pi-config.compaction.open");

// Pi exposes a renderer for custom entries only. Keep its native Ctrl+O state and
// mouse dispatch, with local disclosures for the header and individual sections.
function installDisplay(manager: ExtensionContext["sessionManager"], estimates: WeakMap<CompactionEntry, number>) {
	const host = CompactionSummaryMessageComponent?.prototype as any;
	if (typeof host?.updateDisplay !== "function") return;
	const original = host[ORIGINAL] ??= host.updateDisplay;
	host.updateDisplay = function () {
		const theme = liveTheme();
		if (!theme || !this.message || !this.markdownTheme) return original.call(this);
		const { summary, tokensBefore } = this.message;
		const entry = this.messageId ? manager.getEntry(this.messageId) : getLatestCompactionEntry(manager.getBranch());
		const after = entry?.type === "compaction" && entry.summary === summary && entry.tokensBefore === tokensBefore
			? (entry.details as { tokensAfter?: number } | undefined)?.tokensAfter ?? estimates.get(entry) : undefined;
		const counts = !tokensBefore ? "" : typeof after === "number" && Number.isFinite(after) && after >= 0
			? ` · ${shortCount(tokensBefore)} → ~${shortCount(after)} tokens` : ` · from ${shortCount(tokensBefore)} tokens`;
		const open: Set<number> = this[OPEN] ??= new Set();
		const content = new Container();
		const tree = entry && activity()?.(`compaction:${entry.id}`, "compaction", content, theme, this.expanded);
		const row = (label: string, index: number) => {
			content.addChild(new MouseRegion({ render: width => [truncateToWidth(label, width)], invalidate() {} }, event => {
				if (event.type !== "click" || event.button !== "left" || this.expanded) return;
				if (open.has(index)) open.delete(index); else open.add(index);
				this.updateDisplay();
				return { handled: true };
			}));
		};
		this.clear();
		this.paddingY = 0;
		this.setBgFn(undefined);
		this.addChild(tree ?? content);
		row(theme.fg("success", tree ? " ≡  " : "≡  ") + theme.fg("toolTitle", "Context compacted") + theme.fg("dim", counts), 0);
		if (!this.expanded && !open.has(0)) return;
		const parts = sections(summary);
		parts.forEach(({ title, body, files }, i) => {
			const branch = i === parts.length - 1 ? "└" : "├";
			row(theme.fg("border", `${branch}  `) + theme.fg("dim", stripTerminalSequences(title).replace(/\s+/g, " ")), i + 1);
			if (!body || (!this.expanded && !open.has(i + 1))) return;
			if (files) {
				const text = stripTerminalSequences(body).replace(/^<read-files>$/gm, "Read")
					.replace(/^<modified-files>$/gm, "Modified").replace(/^<\/(read|modified)-files>\n?/gm, "").trimEnd();
				content.addChild(new Text(text, 2, 0));
			} else {
				content.addChild(new Markdown(body, 2, 0, this.markdownTheme, undefined, { transform: (text, availableWidth) => {
					const context = { messageType: "summary", isStreaming: false, availableWidth, messageId: this.messageId, timestamp: this.timestamp };
					for (const transform of this.markdownTransformers ?? []) {
						try {
							const next = transform(text, context);
							if (typeof next === "string") text = next;
						} catch { /* Like Pi, skip a failed transformer. */ }
					}
					return text;
				} }));
			}
		});
	};
}

export default function (pi: ExtensionAPI) {
	const estimates = new WeakMap<CompactionEntry, number>();
	pi.on("session_start", (_, ctx) => {
		if (ctx.mode === "tui") installDisplay(ctx.sessionManager, estimates);
	});

	function start(ctx: ExtensionContext, model: Model, settings: SettingsManager, preparation: Preparation, branch: SessionEntry[]) {
		const session = ctx.sessionManager.getSessionId();
		const registry = ctx.modelRegistry;
		const thinking = pi.getThinkingLevel();
		const depth = branch.length;
		const anchor = branch[depth - 1].id;
		const controller = new AbortController();
		const { signal } = controller;
		const usage: NonNullable<CompactionResult["usage"]>[] = [];
		const retry = settings.getProviderRetrySettings();
		const idle = settings.getHttpIdleTimeoutMs();
		const valid = (current: ExtensionContext, entries: SessionEntry[]) => {
			const selected = current.model;
			return !signal.aborted && current.sessionManager.getSessionId() === session &&
				selected?.provider === model.provider && selected.id === model.id && selected.api === model.api &&
				selected.baseUrl === model.baseUrl && selected.contextWindow === model.contextWindow && pi.getThinkingLevel() === thinking &&
				entries[depth - 1]?.id === anchor && !entries.slice(depth).some(e => e.type === "context_edit" || e.type === "compaction");
		};
		// Pi appends a cumulative file inventory *after* generation. Limit only the read-only
		// part of that attachment, and keep the entire list on the saved checkpoint.
		const { read, edited, written } = preparation.fileOps;
		const readFiles = [...read].filter(path => !edited.has(path) && !written.has(path));
		const omitted = readFiles.length - INLINE_READS;
		if (omitted > 0) preparation.fileOps.read = new Set(readFiles.slice(omitted));
		const result = compact(preparation, model, undefined, undefined, HANDOFF, signal, thinking, (m, context, options) => {
			if (!valid(ctx, ctx.sessionManager.getBranch())) throw new Error("Obsolete compaction draft");
			const stream = registry.streamSimple(m, context, {
				...options, ...retry, timeoutMs: retry.timeoutMs ?? (idle === 0 ? 2147483647 : idle),
				websocketConnectTimeoutMs: settings.getWebSocketConnectTimeoutMs(),
				identity: { userAgent: "detailed", version: VERSION, attribution: PI_ATTRIBUTION },
			});
			// A split summary can have two responses. Neither may be blank or incomplete.
			void stream.result().then(reply => {
				if (reply.usage) usage.push(reply.usage);
				if (reply.stopReason !== "stop" || !reply.content.some(b => b.type === "text" && b.text.trim())) controller.abort();
			}).catch(() => controller.abort());
			return stream;
		}).then(draft => {
			if (omitted > 0) {
				draft.summary += `\n\n[${omitted} other read-only paths in the session's compaction details.readFiles.]`;
			}
			// Pi sorts even short lists. Keep recency for the next draft's cutoff.
			draft.details = { ...draft.details as object, readFiles };
			return draft;
		}).catch(() => undefined); // One speculative attempt; Pi owns foreground retries.
		return { session, model, valid, controller, result, settings: preparation.settings, usage, ctx, offered: undefined as CompactionResult | undefined };
	}

	let draft: ReturnType<typeof start> | undefined;
	function discard() {
		const job = draft;
		draft = undefined;
		if (!job) return;
		job.controller.abort();
		// Pi records adopted summaries. Only log completed, unused work here (Pi 1.10+).
		if (job.usage.length && "appendUsage" in pi && typeof pi.appendUsage === "function" &&
			job.ctx.sessionManager.getSessionId() === job.session) {
			for (const usage of job.usage) pi.appendUsage({ kind: "unused_compaction", provider: job.model.provider, model: job.model.id, usage });
		}
	}
	pi.on("session_shutdown", discard);
	pi.on("session_tree", discard);
	pi.on("model_select", discard);
	pi.on("thinking_level_select", discard);
	pi.on("session_compact", ({ fromExtension }, ctx) => {
		// Later hooks can replace the offer. Pi's event can name an older entry with
		// identical summary text, so check what was actually saved on this branch.
		const offered = draft?.offered;
		const entry = (offered || ctx.mode === "tui") && getLatestCompactionEntry(ctx.sessionManager.getBranch());
		if (entry && offered && fromExtension && entry.firstKeptEntryId === offered.firstKeptEntryId && entry.usage === offered.usage) draft = undefined;
		else discard();
		// Pi already saved foreground compactions. Mirror its event estimate for
		// the live row without changing history or guessing on session replay.
		if (entry && ctx.mode === "tui") {
			const { messages } = ctx.sessionManager.buildSessionProjection();
			estimates.set(entry, messages.reduce((sum, m) => sum + estimateTokens(m), 0));
		}
	});
	pi.on("session_compact_failed", discard);

	// Both boundaries run *after* all turn_end edits have been committed. Never await
	// the provider here, or write a checkpoint just because a draft finished.
	function maybeStart(ctx: ExtensionContext) {
		const { model } = ctx;
		// A virtual router can select a different provider when given the summary prompt.
		if (!model || !Number.isFinite(model.contextWindow) || model.api === "pi-virtual" || ctx.signal?.aborted) return;
		const config = pi.getSettings();
		if (!enabled(config)) return discard();
		if (draft) return;
		const settings = SettingsManager.inMemory(config);
		const budget = settings.getCompactionSettings(model);
		const threshold = model.contextWindow - budget.reserveTokens;
		const tokens = ctx.getContextUsage()?.tokens;
		if (!tokens || tokens < threshold * START || tokens > threshold) return;
		const branch = ctx.sessionManager.getBranch();
		const preparation = prepare(branch, model, budget, tokens);
		if (preparation) draft = start(ctx, model, settings, preparation, branch);
	}
	pi.on("turn_start", (_, ctx) => maybeStart(ctx));
	pi.on("agent_settled", ({ aborted }, ctx) => aborted ? discard() : maybeStart(ctx));

	pi.on("session_before_compact", async (event, ctx) => {
		const job = draft;
		if (!job) return;
		const { signal, preparation, branchEntries } = event;
		if (event.reason !== "threshold" || event.customInstructions !== undefined || signal.aborted || !enabled(pi.getSettings()) ||
			!job.valid(ctx, branchEntries) || preparation.settings.keepRecentTokens !== job.settings.keepRecentTokens ||
			preparation.settings.reserveTokens !== job.settings.reserveTokens) return discard();
		// Let the running request finish rather than starting a second one. Esc must
		// also release this hook if the provider doesn't acknowledge cancellation.
		const aborted = new Promise<undefined>(resolve => job.controller.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
		const cancel = () => job.controller.abort();
		signal.addEventListener("abort", cancel, { once: true });
		try {
			const result = await Promise.race([job.result, aborted]);
			if (!result || draft !== job || !enabled(pi.getSettings())) return;
			const branch = ctx.sessionManager.getBranch();
			if (!job.valid(ctx, branch)) return;
			const tokensAfter = estimateDraft(branch, result, preparation);
			if (!tokensAfter || tokensAfter >= (job.model.contextWindow - preparation.settings.reserveTokens) * START) return;
			// Keep the snapshot's boundary, NOT the newer one. Everything since it survives verbatim.
			job.offered = { ...result, tokensBefore: preparation.tokensBefore, details: { ...result.details as object, background: true, tokensAfter } };
			return { compaction: job.offered };
		} finally {
			signal.removeEventListener("abort", cancel);
			if (draft === job && !job.offered) discard();
		}
	});
}
