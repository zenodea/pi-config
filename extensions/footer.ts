/** The local session's footer, drawn by modal-editor.ts in the bottom border. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { OPEN_BLOCKED, OPEN_GALLERY, OPEN_UNREAD_DM, STATUS_LINE, type StatusHit } from "./lib/status-line.ts";

function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;

		ctx.ui.setFooter((_tui, theme, footerData) => {
			let contextCache: { at: number; usage: ReturnType<typeof ctx.getContextUsage> } | undefined;
			let totals: { leaf: string | null; cost: number; answered: boolean } | undefined;

			const statusLine = (hits: StatusHit[] = [], borderColor?: (text: string) => string): string => {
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

				let model = theme.fg("dim", ctx.model?.id || "no-model");
				if (ctx.model?.reasoning) {
					const level = pi.getThinkingLevel();
					const paint = borderColor ?? theme.getThinkingBorderColor(level);
					model += theme.fg("dim", " • ") + paint(level === "off" ? "thinking off" : level);
				}

				// Show permissions first, with the judge model and mode in one segment.
				const judges: string[] = [], modes: string[] = [];
				const others: { key: string; text: string }[] = [];
				for (const [key, raw] of [...footerData.getExtensionStatuses()].sort(([a], [b]) => a.localeCompare(b))) {
					const text = raw.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim().replace(/\bjudge:(?:[^/\s]+\/)?/, "");
					if (!text) continue;
					if (key === "artifacts") {
						// A concrete color bypasses script.ts's automatic italics for muted theme tokens.
						others.push({ key, text: theme.style(text, { fg: theme.colors.mdLink }) });
						continue;
					}
					const colored = key === "chat"
						? text.split(" · ").map(part => theme.fg(part.startsWith("⚑") ? "warning" : "accent", part)).join(theme.fg("dim", " · "))
						: text.includes("\x1b[") ? text : theme.fg(text === "yolo" ? "warning" : "dim", text);
					if (key.includes("permission")) (key.includes("classifier") ? judges : modes).push(theme.italic(colored));
					else others.push({ key, text: theme.italic(colored) });
				}
				const permissions = [...judges, ...modes].join(theme.italic(theme.fg("dim", " · ")));
				const separator = theme.italic(theme.fg("dim", " │ "));
				let line = [theme.italic(model), theme.italic(stats), permissions].filter(Boolean).join(separator);
				for (const { key, text } of others) {
					line += separator;
					const badge = (event: string, from: number, to = text.length) => {
						if (from < 0) return;
						const col = visibleWidth(line);
						hits.push({ start: col + visibleWidth(text.slice(0, from)), end: col + visibleWidth(text.slice(0, to)), open: () => pi.events.emit(event, undefined) });
					};
					if (key === "artifacts") badge(OPEN_GALLERY, 0);
					if (key === "chat") {
						badge(OPEN_BLOCKED, text.indexOf("⚑"), text.indexOf("blocked") + "blocked".length);
						badge(OPEN_UNREAD_DM, text.indexOf("●"));
					}
					line += text;
				}
				return line;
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
