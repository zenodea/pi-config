import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme, transcript, USER_HEAD } from "./lib/live.ts";

const BAR = "▌";
const END = "\x1b]133;B\x07";

interface Pinned {
	view: any;
	row: number;
	text: string;
	rect?: { x: number; y: number; width: number };
}

function currentMessage(tui: any): Pinned | undefined {
	const found = transcript(tui);
	if (!found) return undefined;
	const { view, box, rows } = found;

	const top = view.scrollTop;
	for (let row = Math.min(top, rows.length - 1); row >= 0; row--) {
		const first = rows[row] ?? "";
		if (!first.includes(USER_HEAD)) continue;
		if (row === top) return undefined;
		const lines: string[] = [];
		for (let r = row + 1; !first.includes(END) && r < rows.length; r++) {
			const line = rows[r]!;
			if (line.startsWith("\x1b]133;A")) break;
			lines.push(stripTerminalSequences(line).trim());
			if (line.includes(END)) break;
		}
		const text = lines.join(" ").replace(/\s+/g, " ").trim();
		return text ? { view, row, text, rect: box.rect } : undefined;
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	let tui: any;
	let overlay: { hide(): void } | undefined;
	let pinned: Pinned | undefined;

	const row = {
		render(width: number): string[] {
			const theme = liveTheme();
			if (!theme || !pinned || width < 6) return [];
			const room = width - 4;
			const body = truncateToWidth(theme.fg("userMessageText", pinned.text), room, "…");
			const pad = " ".repeat(Math.max(0, room - visibleWidth(body)));
			return [theme.bg("userMessageBg", `${theme.fg("accent", BAR)} ${body}${pad} ${theme.fg("muted", "↑")}`)];
		},
		invalidate() {},
		handleMouse(event: { type?: string; button?: string }) {
			if (event.type !== "click" || event.button !== "left" || !pinned) return undefined;
			pinned.view.scrollTo(pinned.row, { disableFollow: true });
			tui?.requestRender?.();
			return { handled: true };
		},
	};

	const options: Record<string, unknown> = {
		anchor: "top-left",
		width: "100%",
		maxHeight: 1,
		margin: 0,
		nonCapturing: true,
		visible: () => visible(),
	};

	const visible = (): boolean => {
		const theme = liveTheme();
		try {
			pinned = tui && theme ? currentMessage(tui) : undefined;
		} catch {
			pinned = undefined;
		}
		const rect = pinned?.rect;
		if (rect && rect.width > 0) {
			options.row = rect.y;
			options.col = rect.x;
			options.width = rect.width;
		}
		return pinned !== undefined;
	};

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		overlay?.hide();
		overlay = undefined;
		ctx.ui.setWidget(
			"pinned-prompt",
			(host) => {
				tui = host;
				if (!overlay && tui?.showOverlay) {
					overlay = tui.showOverlay(row, options);
				}
				return { render: () => [], invalidate() {} };
			},
			{ placement: "belowEditor" },
		);
	});

	pi.on("session_shutdown", async () => {
		overlay?.hide();
		overlay = undefined;
		tui = undefined;
	});
}
