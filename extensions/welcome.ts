/**
 * Welcome - the picture an empty session opens with.
 *
 * A huge pizza whose centre is the top-left corner of the screen, so a quarter
 * of it fills the view. It turns slowly like a pie on a turntable, heat ripples
 * out through the cheese, and the crust is a band of ◓. Two thirds of the way
 * down, over the picture: the name and "version · model".
 *
 * It shows while the transcript and the prompt are empty, and goes with the
 * first key. Narrower than 40 columns or shorter than 10 rows there is no
 * picture, only the two lines.
 */

import { type ExtensionAPI, type Theme, VERSION } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme, transcript } from "./lib/live.ts";

const GLYPH = "◓";
const INTERVAL_MS = 67;
const MIN_COLUMNS = 40;
const MIN_ROWS = 10;
const NAME = "pi";

/** One cell of the picture: two terminal columns. `level` is how lit it is, 0 (nothing) to 1. */
interface Cell {
	symbol: string;
	level: number;
}

/** The picture `seconds` into the animation, `columns` cells wide and `rows` tall, row by row. */
function corner(seconds: number, columns: number, rows: number): Cell[] {
	const cells: Cell[] = Array.from({ length: columns * rows }, () => ({ symbol: " ", level: 0 }));
	// A cell is two characters wide and one row tall: about 0.84 rows wide.
	const sx = 0.84;
	// The crust passes near the far corner, whatever the screen's shape.
	const radius = Math.hypot(columns * sx, rows) * 0.88;
	const spin = seconds * 0.07;
	const toppings = Array.from({ length: 34 }, (_, k) => ({
		r: ((7 + ((k * 37) % 39) + (k % 3) * 0.6) * radius) / 50,
		a: (k * 0.618 * Math.PI * 2) % (Math.PI * 2),
		olive: k % 5 === 0,
	}));
	const slice = Math.PI / 6;
	const mod = (value: number, by: number) => ((value % by) + by) % by;
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < columns; x++) {
			const px = x * sx;
			const dist = Math.hypot(px, y);
			// Offset half a slice so no cut lies along the screen's top edge.
			const angle = Math.atan2(y, px) - spin + slice / 2;
			const cell = cells[y * columns + x]!;
			if (dist > radius + 1.2) continue;
			if (dist > radius - 1.4) {
				// The crust: a band of marks, bumpy as dough.
				cell.symbol = GLYPH;
				cell.level = 0.42 + 0.18 * (0.5 + 0.5 * Math.sin(angle * 23));
				continue;
			}
			// Slice cuts every 30 degrees: thin empty lines.
			const off = Math.abs(mod(angle, slice) - slice / 2);
			if (Math.abs(slice / 2 - off) * dist < 0.55) continue;
			const heat = Math.max(0, Math.sin(dist * 0.42 - seconds * 1.7)) ** 3;
			const topping = toppings.find((t) => Math.hypot(px - t.r * Math.cos(t.a + spin), y - t.r * Math.sin(t.a + spin)) < (t.olive ? 1.0 : 2.1));
			if (topping?.olive) Object.assign(cell, { symbol: "○", level: 0.34 + 0.3 * heat });
			else if (topping) Object.assign(cell, { symbol: "●", level: 0.38 + 0.4 * heat });
			else Object.assign(cell, { symbol: heat > 0.55 ? "∘" : "·", level: 0.1 + 0.32 * heat });
		}
	}
	return cells;
}

/** The red, green and blue of one of the theme's colours, when the theme gives it as such. */
function rgb(theme: Theme, color: "dim" | "text"): [number, number, number] | undefined {
	const match = /38;2;(\d+);(\d+);(\d+)/.exec(theme.getFgAnsi(color));
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

/** The whole view: the picture with the two captions over it. */
function draw(theme: Theme, seconds: number, width: number, height: number, model: string): string[] {
	const lines: string[] = Array.from({ length: height }, () => "");
	if (height === 0 || width < 4) return lines;
	const labels = Math.min(height, 2);
	const captions = [NAME, `v${VERSION} · ${model}`].slice(0, labels).map((caption) => truncateToWidth(caption, width, "…"));
	const picture = width >= MIN_COLUMNS && height >= MIN_ROWS;
	// The captions sit two thirds of the way down over the picture, in the middle without it.
	const top = picture ? Math.min(height - labels, Math.floor((height * 2) / 3)) : Math.max(0, Math.floor((height - labels) / 2) - 1);
	const at = captions.map((caption) => Math.floor((width - visibleWidth(caption)) / 2));
	const shown = captions.map((caption, i) => (i === 0 ? theme.bold(caption) : theme.fg("dim", caption).replace(/\x1b\[2?3m/g, "")));
	if (!picture) {
		captions.forEach((_, i) => (lines[top + i] = " ".repeat(at[i]!) + shown[i]));
		return lines;
	}

	const dim = rgb(theme, "dim");
	const crest = rgb(theme, "text");
	const dimCode = theme.getFgAnsi("dim");
	// Faint dim, dim, then toward the text colour, in a few steps so the screen stays cheap to draw.
	const ink = (level: number): string => {
		if (level < 0.22) return `\x1b[2m${dimCode}`;
		if (level < 0.5 || !dim || !crest) return `\x1b[22m${dimCode}`;
		const amount = 0.7 * (Math.round((level - 0.5) * 2 * 5) / 5);
		const mixed = dim.map((from, i) => Math.round(Math.min(255, Math.max(0, from + (crest[i]! - from) * amount))));
		return `\x1b[22m\x1b[38;2;${mixed.join(";")}m`;
	};

	const columns = Math.floor(width / 2);
	const cells = corner(seconds, columns, height);
	const widest = Math.max(...captions.map((caption) => visibleWidth(caption)));
	const quietLeft = Math.max(0, Math.floor((width - widest) / 2) - 6);
	const quietRight = Math.floor((width + widest) / 2) + 6;
	for (let y = 0; y < height; y++) {
		const caption = y >= top && y < top + labels ? y - top : undefined;
		let out = "";
		let lastInk = "";
		// The terminal column the output has reached.
		let reached = 0;
		let written = false;
		for (let x = 0; x < columns; x++) {
			const column = x * 2;
			if (caption !== undefined) {
				const start = Math.max(0, at[caption]! - 1);
				const end = at[caption]! + visibleWidth(captions[caption]!) + 1;
				if (column + 2 > start && column < end) {
					// The caption, with a space either side, in place of these cells.
					if (!written) {
						out += `\x1b[22;39m${" ".repeat(Math.max(0, at[caption]! - reached))}${shown[caption]}`;
						reached = Math.max(reached, at[caption]!) + visibleWidth(captions[caption]!);
						written = true;
						lastInk = "";
					}
					continue;
				}
				if (column < reached) continue;
				out += " ".repeat(column - reached);
				reached = column;
			}
			const cell = cells[y * columns + x]!;
			// Under and around the captions the picture falls to a whisper.
			const nearText = y + 1 >= top && y <= top + labels && column >= quietLeft && column < quietRight;
			const level = nearText ? cell.level * 0.25 : cell.level;
			if (level <= 0.02 || cell.symbol === " ") {
				out += "  ";
			} else {
				const next = ink(level);
				if (next !== lastInk) {
					out += next;
					lastInk = next;
				}
				out += `${cell.symbol} `;
			}
			reached += 2;
		}
		lines[y] = `${out}\x1b[22;39m`;
	}
	return lines;
}

export default function (pi: ExtensionAPI) {
	let tui: any;
	let overlay: { hide(): void } | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let started: number | undefined;
	let shown = false;
	let height = 0;
	let model = "";
	let editorText: () => string = () => "";
	// Once something was typed or said, the picture is over for this session.
	let over = false;

	const options: Record<string, unknown> = { anchor: "top-left", width: "100%", margin: 0, nonCapturing: true, visible: () => visible() };

	const visible = (): boolean => {
		shown = false;
		if (over || !tui) return false;
		try {
			const found = transcript(tui);
			const rect = found?.box?.rect;
			if (!found || !rect || rect.width <= 0) return false;
			if (found.rows.some((row) => row.replace(/\x1b\[[0-9;:]*m|\x1b\][^\x07]*\x07/g, "").trim()) || editorText()) {
				over = true;
				return false;
			}
			height = rect.height ?? found.view.viewportHeight ?? 0;
			Object.assign(options, { row: rect.y, col: rect.x, width: rect.width, maxHeight: height });
			shown = height > 0;
		} catch {
			shown = false;
		}
		if (!shown) started = undefined;
		return shown;
	};

	const picture = {
		render(width: number): string[] {
			const theme = liveTheme();
			if (!theme || !shown) return [];
			started ??= Date.now();
			return draw(theme, (Date.now() - started) / 1000, width, height, model);
		},
		invalidate() {},
	};

	const stop = () => {
		clearInterval(timer);
		timer = undefined;
		overlay?.hide();
		overlay = undefined;
	};

	pi.on("session_start", (_event, ctx) => {
		stop();
		if (ctx.mode !== "tui") return;
		over = ctx.sessionManager.getBranch().some((entry) => entry.type === "message");
		started = undefined;
		model = ctx.model?.id ?? "no model";
		editorText = () => ctx.ui.getEditorText();
		ctx.ui.setWidget(
			"welcome",
			(host) => {
				tui = host;
				if (!overlay && tui?.showOverlay) overlay = tui.showOverlay(picture, options);
				return { render: () => [], invalidate() {} };
			},
			{ placement: "belowEditor" },
		);
		// The picture moves; when it is gone the timer goes too.
		timer = setInterval(() => {
			if (over) stop();
			else if (shown) tui?.requestRender?.();
		}, INTERVAL_MS);
		timer.unref();
	});
	pi.on("model_select", (event) => {
		model = event.model.id;
	});
	pi.on("input", () => {
		over = true;
	});
	pi.on("session_shutdown", () => {
		stop();
		tui = undefined;
	});
}
