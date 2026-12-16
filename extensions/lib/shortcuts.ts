// The keys my extensions listen to, from <agent dir>/shortcuts.json (a link to shortcuts.json
// in this repo). pi's own keys are in keybindings.json; pi rejects names it does not know
// there, so these have a file of their own. An empty value means no key.
//
//   fidget    open and close the toys            vocab     open and close the dictionary
//   tetris    open the toys on Tetris            todo      open and close the todo panel
//   artifact  open this project's latest artifact in the browser
//   chat      open and close the chat screen
//   voice     turn voice typing on and off

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";

export const OPEN_VOCAB = "dotfiles.pi.vocab.open";

let configured: Record<string, unknown> | undefined;

/** The key for `name`: what the file says, else `fallback`; undefined when it is set to nothing. */
export function shortcut(name: string, fallback?: string): KeyId | undefined {
	if (!configured) {
		try {
			configured = JSON.parse(readFileSync(join(getAgentDir(), "shortcuts.json"), "utf8")) ?? {};
		} catch {
			configured = {};
		}
	}
	const key = typeof configured![name] === "string" ? (configured![name] as string).trim() : fallback;
	return key ? (key as KeyId) : undefined;
}
