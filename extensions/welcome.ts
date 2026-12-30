/** The name, version and model in an empty transcript, until the first draft or message. */
import { type ExtensionAPI, VERSION } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme } from "./lib/live.ts";
import { onTranscriptPaint } from "./lib/transcript-paint.ts";

export default function (pi: ExtensionAPI) {
	let unpaint: (() => void) | undefined;
	let model = "";
	const dismiss = () => {
		unpaint?.();
		unpaint = undefined;
	};

	pi.on("session_start", (_event, ctx) => {
		dismiss();
		if (ctx.mode !== "tui" || ctx.sessionManager.getBranch().some(entry => entry.type === "message")) return;
		model = ctx.model?.id ?? "no model";
		ctx.ui.setWidget("welcome", (tui) => {
			const painting = onTranscriptPaint(tui, "welcome", (lines, found) => {
				if (!found?.box.rect) return;
				if (ctx.ui.getEditorText() || found.rows.some(row => stripTerminalSequences(row).trim())) return dismiss();
				const { x, y, width, height } = found.box.rect;
				const theme = liveTheme();
				if (!theme || width < 4 || height < 1) return;
				const out = lines.slice();
				const top = y + Math.max(0, Math.floor((height - 2) / 2));
				const center = (text: string) => " ".repeat(x + Math.floor((width - visibleWidth(text)) / 2)) + text;
				out[top] = center(theme.bold("pi"));
				if (height > 1) out[top + 1] = center(theme.fg("dim", truncateToWidth(`v${VERSION} · ${model}`, width, "…")));
				return out;
			});
			unpaint = painting.dispose;
			return { render: () => [], ...painting };
		}, { placement: "belowEditor" });
	});
	pi.on("model_select", event => { model = event.model.id; });
	pi.on("input", dismiss);
	pi.on("session_shutdown", dismiss);
}
