/**
 * Voice - hold space in the prompt and talk; the words appear where the cursor is.
 * The phrase the model may still change is dim, and settles when I pause. A tap of
 * space is still a space.
 *
 * Nothing leaves this machine. pw-record (PipeWire) opens the microphone only while
 * space is held, and its sound is piped to listen.sh, which runs the speech model in
 * a box with no network and none of my files. No sound is written to disk.
 *
 * Needs a terminal that reports key releases (the Kitty keyboard protocol), bubblewrap
 * and PipeWire; `npm install` brings the speech toolkit and Git LFS the model.
 * modal-editor.ts hands the space key over and draws the words.
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, isKittyProtocolActive, matchesKey } from "@earendil-works/pi-tui";

const LISTEN = fileURLToPath(new URL("./listen.sh", import.meta.url));
const MIC = ["--raw", "--rate", "16000", "--channels", "1", "--format", "f32", "--latency", "40ms", "-"];
// Space held this long is a hold, not a tap.
const HOLD_MS = 250;
// A held key repeats: this long without a repeat means its release was missed.
const QUIET_MS = 1500;
// The last word is still in the air when the key comes up.
const TAIL_MS = 200;

/** What the model hears: `done` is settled, `guess` is the phrase it may still change. */
export interface Words {
	done: string;
	guess: string;
}
/** Where the words go, given by modal-editor.ts. A call without words ends the dictation. */
export type Hear = (words?: Words) => void;

// modal-editor.ts finds the space-key handler here.
const VOICE = Symbol.for("dotfiles.pi.voice");

let notify: (message: string) => void = () => {};
// Space is down, as far as the key events say.
let down = false;
let lastSpace = 0;
let hold: ReturnType<typeof setTimeout> | undefined;
let talk: { stop: (now?: boolean) => void } | undefined;

/** Open the microphone and the boxed model; the words go to `hear` until stop(). */
function listen(hear: Hear): { stop: (now?: boolean) => void } {
	const mic = spawn("pw-record", MIC, { stdio: ["ignore", "pipe", "ignore"] });
	const box = spawn(LISTEN, { stdio: ["pipe", "pipe", "pipe"] });
	let problem = "";
	let over = false;
	const end = (failed: boolean) => {
		if (over) return;
		over = true;
		mic.kill();
		hear();
		if (failed) notify(problem || "voice: the listener stopped");
	};
	mic.on("error", () => {
		problem = "voice: pw-record (PipeWire) is not installed";
		box.kill();
		end(true);
	});
	box.on("error", (error) => {
		problem = `voice: ${error.message}`;
		end(true);
	});
	box.stdin.on("error", () => {}); // the box went first
	mic.stdout.pipe(box.stdin);
	box.stderr.on("data", (chunk) => (problem ||= String(chunk).trim().split("\n")[0] ?? ""));
	createInterface(box.stdout).on("line", (line) => {
		try {
			if (!over) hear(JSON.parse(line));
		} catch {
			// Not a line of words.
		}
	});
	box.on("close", (code) => end(Boolean(code)));

	hear({ done: "", guess: "" });
	// A missed release shows as the key no longer repeating.
	const watch = setInterval(() => performance.now() - lastSpace > QUIET_MS && release(), 250);
	return {
		// Closing the microphone ends the model's input; it settles what is left and exits.
		stop: (now = false) => {
			clearInterval(watch);
			if (now) mic.kill();
			else setTimeout(() => mic.kill(), TAIL_MS);
		},
	};
}

function release(now = false): void {
	down = false;
	clearTimeout(hold);
	talk?.stop(now);
	talk = undefined;
}

/** A key pressed in the prompt. True when it was the held space, which types nothing. */
function key(data: string, hear: Hear): boolean {
	if (!isKittyProtocolActive()) return false;
	if (!matchesKey(data, "space")) {
		// Another key before the hold counted: this is typing.
		if (!talk) release();
		return false;
	}
	const at = performance.now();
	const repeat = down && (isKeyRepeat(data) || at - lastSpace < QUIET_MS);
	lastSpace = at;
	if (repeat) return true;
	down = true;
	clearTimeout(hold);
	hold = setTimeout(() => down && (talk ??= listen(hear)), HOLD_MS);
	return false;
}

export default function (pi: ExtensionAPI) {
	let unlisten: (() => void) | undefined;
	pi.on("session_start", (_event, ctx) => {
		unlisten?.();
		unlisten = undefined;
		if (ctx.mode !== "tui") return;
		notify = (message) => ctx.ui.notify(message, "error");
		(globalThis as any)[VOICE] = key;
		// Releases reach no component, so the end of the hold is read from the raw input.
		unlisten = ctx.ui.onTerminalInput((data) => {
			if (isKeyRelease(data) && matchesKey(data, "space")) release();
			return undefined;
		});
	});
	pi.on("session_shutdown", () => {
		unlisten?.();
		unlisten = undefined;
		release(true);
	});
}
