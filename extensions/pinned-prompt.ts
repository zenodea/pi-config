import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getPngDimensions, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme, transcript, USER_HEAD } from "./lib/live.ts";
import { clipPicture } from "./lib/message-body.ts";

const PIN_PAINT = Symbol.for("dotfiles.pi.pin-paint");
const BAR = "▌";
const END = "\x1b]133;B\x07";

interface Pinned {
	view: any;
	row: number;
	text: string;
	picture?: string;
	rect: { x: number; y: number; width: number };
}

// Pi drops a whole image when an overlay touches it. Re-anchor the visible strip below the pin.
function belowPin(line: string, anchor: string, hidden: number, room: number): string | undefined {
	const match = /\x1b_G[^;]*,r=(\d+)[^;]*;/.exec(line);
	if (!match) return;
	const rows = Number(match[1]);
	const shown = Math.min(rows - hidden, room);
	if (shown <= 0) return;
	// The first 32 base64 characters contain the PNG dimensions, even for chunked uploads.
	const start = match.index + match[0].length;
	const height = getPngDimensions(line.slice(start, start + 32))?.heightPx;
	if (height) return clipPicture(anchor, { rows, height }, hidden, shown);
}

function currentMessage(tui: any, layout: any, screen: string[]): Pinned | undefined {
	const found = transcript(tui, layout);
	if (!found) return undefined;
	const { view, box, rows } = found;

	if (!box.rect || box.rect.width < 6 || !view.viewportHeight) return undefined;
	const top = view.scrollTop;
	const anchor = screen[box.rect.y] ?? "";
	const overlaps = anchor.includes("\x1b_G");
	let picture: string | undefined;
	for (let row = Math.min(top, rows.length - 1); row >= 0; row--) {
		const first = rows[row] ?? "";
		if (overlaps && !picture && first.includes("\x1b_G")) picture = belowPin(first, anchor, top + 1 - row, view.viewportHeight - 1);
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
		return text ? { view, row, text, picture, rect: box.rect } : undefined;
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
		visible: () => !!pinned,
	};

	const paint = (screen: string[], layout: any): string[] => {
		try {
			pinned = liveTheme() ? currentMessage(tui, layout, screen) : undefined;
		} catch {
			pinned = undefined;
		}
		if (!pinned) return screen;
		const { rect, picture } = pinned;
		options.row = rect.y;
		options.col = rect.x;
		options.width = rect.width;
		if (!picture) return screen;
		const result = screen.slice();
		result[rect.y] = "";
		result[rect.y + 1] = picture;
		return result;
	};

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		overlay?.hide();
		overlay = undefined;
		ctx.ui.setWidget(
			"pinned-prompt",
			(host: any) => {
				tui = host;
				if (!overlay && host?.showOverlay && typeof host.applySearchHighlights === "function") {
					// currentLayout still holds the previous frame. Use the live layout, once per frame.
					if (!(PIN_PAINT in host)) {
						const original = host.applySearchHighlights.bind(host);
						host.applySearchHighlights = (screen: string[], layout: any) => {
							const lines = original(screen, layout);
							return host[PIN_PAINT]?.(lines, layout) ?? lines;
						};
					}
					host[PIN_PAINT] = paint;
					overlay = host.showOverlay(row, options);
				}
				return { render: () => [], invalidate() {} };
			},
			{ placement: "belowEditor" },
		);
	});

	pi.on("session_shutdown", async () => {
		overlay?.hide();
		overlay = undefined;
		if (tui?.[PIN_PAINT] === paint) tui[PIN_PAINT] = undefined;
		pinned = undefined;
		tui = undefined;
	});
}
