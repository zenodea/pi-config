import type { Theme } from "@earendil-works/pi-coding-agent";
import { colorToHex } from "@earendil-works/pi-tui";

/** An SVG displayed as an image needs its own copy of the page's theme variables. */
export function figureColors(theme: Theme) {
	const hex = (token: keyof Theme["colors"]) => colorToHex(theme.colors[token]);
	const colors = {
		bg: hex("toolSuccessBg"),
		fg: hex("text"),
		muted: hex("muted"),
		border: hex("border"),
		accent: hex("accent"),
		blue: hex("mdLink"),
		green: hex("success"),
		yellow: hex("warning"),
		orange: hex("mdCode"),
		red: hex("error"),
		purple: hex("syntaxKeyword"),
	};
	const variables = Object.entries(colors).map(([name, value]) => `--${name}:${value}`).join(";");
	return { bg: colors.bg, variables };
}
