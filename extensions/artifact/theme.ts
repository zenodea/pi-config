// The artifact pages in pi's colours. The extension writes the current theme's palette to
// <agent dir>/artifacts/theme.json; the server adds it to every stylesheet it sends, after
// the pages' own light and dark colours, so it wins in both. A page picks it up on reload.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type Palette = Record<"bg" | "surface" | "alt" | "border" | "muted" | "text" | "accent" | "danger", string>;

const file = (agentDir: string) => join(agentDir, "artifacts", "theme.json");
const HEX = /^#[0-9a-f]{6}$/i;

/** The 6x6x6 cube and grey ramp of the 256-colour palette, for themes that use indexes. */
function indexed(n: number): string | undefined {
	if (n < 16 || n > 255) return undefined;
	const hex = (values: number[]) => `#${values.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
	if (n >= 232) return hex(Array(3).fill(8 + (n - 232) * 10));
	const step = (value: number) => (value === 0 ? 0 : 55 + value * 40);
	return hex([Math.floor((n - 16) / 36), Math.floor(((n - 16) % 36) / 6), (n - 16) % 6].map(step));
}

/** "#rrggbb" from the escape sequence a theme colours text with. */
function hexOf(ansi: string): string | undefined {
	const rgb = /[34]8;2;(\d+);(\d+);(\d+)/.exec(ansi);
	if (rgb) return `#${rgb.slice(1).map((value) => Number(value).toString(16).padStart(2, "0")).join("")}`;
	const index = /[34]8;5;(\d+)/.exec(ansi);
	return index ? indexed(Number(index[1])) : undefined;
}

/** What the palette needs from pi's theme. */
export interface ThemeColors {
	sourcePath?: string;
	getFgAnsi(color: any): string;
	getBgAnsi(color: any): string;
}

/** The palette of a pi theme; undefined when the theme has no colours of its own (it follows the terminal). */
export function palette(theme: ThemeColors): Palette | undefined {
	const fg = (color: string) => hexOf(theme.getFgAnsi(color));
	const bg = (color: string) => hexOf(theme.getBgAnsi(color));
	const surface = bg("toolPendingBg");
	// The page background is the terminal's: a theme names it for its HTML export.
	let page: string | undefined;
	try {
		const source = JSON.parse(readFileSync(theme.sourcePath ?? "", "utf8"));
		const named = source?.export?.pageBg ?? source?.vars?.bg;
		if (typeof named === "string" && HEX.test(named)) page = named;
	} catch {
		// A built-in theme, or one without a file.
	}
	const found = { bg: page ?? surface, surface, alt: bg("userMessageBg") ?? bg("selectedBg"), border: fg("border"), muted: fg("dim"), text: fg("text"), accent: fg("accent"), danger: fg("error") };
	return Object.values(found).every(Boolean) ? (found as Palette) : undefined;
}

/** Save the palette for the server; false when nothing changed. */
export function savePalette(agentDir: string, colors: Palette | undefined): boolean {
	const next = `${JSON.stringify(colors ?? null)}\n`;
	try {
		if (readFileSync(file(agentDir), "utf8") === next) return false;
	} catch {
		// Not written yet.
	}
	mkdirSync(dirname(file(agentDir)), { recursive: true });
	writeFileSync(file(agentDir), next);
	return true;
}

let cached: { mtime: number; css: string } | undefined;

/** The rules that put the saved palette over a page's own colours; "" when there is none. */
export function themeCss(agentDir: string): string {
	try {
		const mtime = statSync(file(agentDir)).mtimeMs;
		if (cached?.mtime === mtime) return cached.css;
		const colors = JSON.parse(readFileSync(file(agentDir), "utf8")) as Palette | null;
		const valid = colors && Object.values(colors).every((value) => typeof value === "string" && HEX.test(value));
		// The names the gallery, the workspace frame, the kinds and the canvas each use for the same roles.
		const css = !valid
			? ""
			: `\n:root,:host,.kind-canvas{color-scheme:light dark;` +
				`--bg:${colors.bg};--desk:${colors.bg};--accent-ink:${colors.bg};` +
				`--paper:${colors.surface};--card:${colors.surface};--panel:${colors.surface};--glass:${colors.surface}f5;` +
				`--wash:${colors.alt};--code:${colors.alt};--hover:${colors.alt};--danger-bg:${colors.alt};` +
				`--border:${colors.border};--line:${colors.border};--edge:${colors.border};--grid:${colors.border}5e;` +
				`--quiet:${colors.muted};--muted:${colors.muted};--ink:${colors.text};--text:${colors.text};` +
				`--accent:${colors.accent};--warm:${colors.accent};--canvas-accent:${colors.accent};--select:${colors.accent}20;` +
				`--danger:${colors.danger}}\n`;
		cached = { mtime, css };
		return css;
	} catch {
		return "";
	}
}
