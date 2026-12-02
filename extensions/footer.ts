/** The local session's footer, drawn by modal-editor.ts in the bottom border. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

const STATUS_LINE = Symbol.for("dotfiles.pi.status-line");

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;

		ctx.ui.setFooter((_tui, theme, footerData) => {
			let contextCache: { at: number; usage: ReturnType<typeof ctx.getContextUsage> } | undefined;
			let totals: { leaf: string | null; cost: number; answered: boolean } | undefined;

			const statusLine = (): string => {
				const leaf = ctx.sessionManager.getLeafId();
				if (!totals || totals.leaf !== leaf) {
					contextCache = undefined;
					totals = { leaf, cost: 0, answered: false };
					for (const entry of ctx.sessionManager.getBranch()) {
						if (entry.type === "message" && entry.message.role === "assistant") {
							totals.cost += entry.message.usage.cost.total;
							totals.answered = true;
						}
					}
				}
				if (!contextCache || Date.now() - contextCache.at > 1000) {
					contextCache = { at: Date.now(), usage: ctx.getContextUsage() };
				}
				const { usage } = contextCache;
				// Before the first answer, show "?" rather than an estimate.
				const percent = totals.answered ? usage?.percent : null;
				const window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
				const context = `${percent == null ? "?" : `${percent.toFixed(1)}%`}/${formatTokens(window)}`;
				const contextColor = (percent ?? 0) > 90 ? "error" : (percent ?? 0) > 70 ? "warning" : "dim";
				const stats = `${theme.fg("dim", `$${totals.cost.toFixed(3)}`)} ${theme.fg(contextColor, context)}`;

				let model = ctx.model?.id || "no-model";
				if (ctx.model?.reasoning) {
					const level = pi.getThinkingLevel();
					model += level === "off" ? " • thinking off" : ` • ${level}`;
				}

				// Show permissions first, with the judge model and mode in one segment.
				const judges: string[] = [], modes: string[] = [], others: string[] = [];
				for (const [key, raw] of [...footerData.getExtensionStatuses()].sort(([a], [b]) => a.localeCompare(b))) {
					const text = raw.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim().replace(/\bjudge:(?:[^/\s]+\/)?/, "");
					if (!text) continue;
					const group = !key.includes("permission") ? others : key.includes("classifier") ? judges : modes;
					group.push(text.includes("\x1b[") ? text : theme.fg(text === "yolo" ? "warning" : "dim", text));
				}
				const permissions = [...judges, ...modes].join(theme.fg("dim", " · "));
				return theme.italic([theme.fg("dim", model), stats, permissions, ...others].filter(Boolean).join(theme.fg("dim", " │ ")));
			};
			(globalThis as any)[STATUS_LINE] = statusLine;
			return {
				dispose() {
					// A newer session's footer may already have replaced it.
					if ((globalThis as any)[STATUS_LINE] === statusLine) delete (globalThis as any)[STATUS_LINE];
				},
				invalidate() {},
				render: () => [],
			};
		});
	});
}
