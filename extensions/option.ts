/**
 * Option - alt shortcuts on a Mac whose terminal does not treat Option as Meta.
 *
 * Such a terminal sends the character Option makes instead of the key:
 * Option+r arrives as "®", so alt+r never fires. This turns the character
 * back into the key, but only for the letters and digits that an alt shortcut
 * in shortcuts.json or keybindings.json uses. Every other Option character
 * still types itself: with alt+r taken, "®" is a shortcut and "ø" is a letter.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

/** What a US Mac keyboard types for Option + the key (the dead keys e, i, n and u are left out). */
const OPTION: Record<string, string> = {
	a: "å", b: "∫", c: "ç", d: "∂", f: "ƒ", g: "©", h: "˙", j: "∆", k: "˚", l: "¬", m: "µ", o: "ø", p: "π", q: "œ", r: "®", s: "ß", t: "†", v: "√", w: "∑", x: "≈", y: "¥", z: "Ω",
	1: "¡", 2: "™", 3: "£", 4: "¢", 5: "∞", 6: "§", 7: "¶", 8: "•", 9: "ª", 0: "º",
};

/** Every "alt+x" (one letter or digit, no other modifier) named in a JSON file of shortcuts. */
function altKeys(file: string): string[] {
	try {
		const values = Object.values(JSON.parse(readFileSync(join(getAgentDir(), file), "utf8")) ?? {}).flat();
		return values.flatMap((value) => (typeof value === "string" ? (/^(?:alt|option)\+([a-z0-9])$/i.exec(value.trim())?.[1]?.toLowerCase() ?? []) : []));
	} catch {
		return [];
	}
}

export default function (pi: ExtensionAPI) {
	if (process.platform !== "darwin") return;
	let stop: (() => void) | undefined;
	pi.on("session_start", (_event, ctx) => {
		stop?.();
		stop = undefined;
		if (ctx.mode !== "tui") return;
		// The Option character -> the key as a terminal with Meta would send it: Escape, then the letter.
		const keys = new Map([...altKeys("shortcuts.json"), ...altKeys("keybindings.json")].flatMap((key) => (OPTION[key] ? [[OPTION[key], `\x1b${key}`] as const] : [])));
		if (!keys.size) return;
		stop = ctx.ui.onTerminalInput((data) => {
			const key = keys.get(data);
			return key ? { data: key } : undefined;
		});
	});
	pi.on("session_shutdown", () => stop?.());
}
