/**
 * Voice - alt+v turns voice typing on and off. While it is on, what I say appears in
 * the prompt where the cursor is. The phrase the model may still change is dim, and
 * settles when I pause. It turns itself off after a minute of silence.
 *
 * Nothing leaves this machine. pw-record (PipeWire) opens the microphone only while
 * voice is on, and its sound is piped to listen.sh, which runs the speech model in a
 * box with no network and none of my files. No sound is written to disk.
 *
 * Needs bubblewrap and PipeWire. The model (model/) and the speech toolkit (kit/,
 * Linux on x64) are in this repo; their big files come through Git LFS.
 * modal-editor.ts draws the words and shows LISTEN while the microphone is open.
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { shortcut } from "../lib/shortcuts.ts";

const TOGGLE = shortcut("voice", "alt+v");
const LISTEN = fileURLToPath(new URL("./listen.sh", import.meta.url));
const MIC = ["--raw", "--rate", "16000", "--channels", "1", "--format", "f32", "--latency", "40ms", "-"];
// A microphone left on by mistake closes after this long without a new word.
const SILENCE_MS = 60_000;
// The last word is still in the air when the key is pressed.
const TAIL_MS = 200;

/** What the model hears: `done` is settled, `guess` is the phrase it may still change. */
export interface Words {
	done: string;
	guess: string;
}
/** Where the words go. A call without words ends the dictation. */
export type Hear = (words?: Words) => void;

// modal-editor.ts publishes its Hear here.
const HEAR = Symbol.for("dotfiles.pi.hear");
const VOICE = Symbol.for("dotfiles.pi.voice");

// The microphone is open.
let talk: { stop: (now?: boolean) => void; hear: Hear } | undefined;
let warn: (message: string) => void = () => {};

/** Open the microphone and the boxed model; the words go to `hear` until stop(). */
function listen(hear: Hear, notify: (message: string) => void): { stop: (now?: boolean) => void } {
	const mic = spawn("pw-record", MIC, { stdio: ["ignore", "pipe", "ignore"] });
	const box = spawn(LISTEN, { stdio: ["pipe", "pipe", "pipe"] });
	let problem = "";
	let over = false;
	let silence: ReturnType<typeof setTimeout> | undefined;
	// Closing the microphone ends the model's input; it settles what is left and exits.
	const stop = (now = false) => {
		clearTimeout(silence);
		if (now) mic.kill();
		else setTimeout(() => mic.kill(), TAIL_MS);
	};
	const end = (failed: boolean) => {
		if (over) return;
		over = true;
		stop(true);
		talk = undefined;
		hear();
		if (failed) notify(problem || "voice: the listener stopped");
	};
	const heard = (words: Words) => {
		clearTimeout(silence);
		silence = setTimeout(stop, SILENCE_MS);
		hear(words);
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
			if (!over) heard(JSON.parse(line));
		} catch {
			// Not a line of words.
		}
	});
	box.on("close", (code) => end(Boolean(code)));

	heard({ done: "", guess: "" });
	return { stop };
}

function toggle(hear: Hear | undefined, notify: (message: string) => void): void {
	if (talk) return talk.stop();
	if (!hear) return notify("voice: modal-editor.ts is not loaded, so there is nowhere to put the words");
	talk = { ...listen(hear, notify), hear };
}

function release(hear: Hear): void {
	if (talk?.hear === hear) talk.stop(true);
}

export default function (pi: ExtensionAPI) {
	(globalThis as any)[VOICE] = { toggle: (hear: Hear) => toggle(hear, warn), release };
	pi.on("session_start", (_event, ctx) => {
		warn = (message) => ctx.ui.notify(message, "error");
	});
	if (TOGGLE) {
		pi.registerShortcut(TOGGLE, {
			description: "Turn voice typing on or off",
			handler: async (ctx) => toggle((globalThis as any)[HEAR] as Hear | undefined, (message) => ctx.ui.notify(message, "error")),
		});
	}
	pi.on("session_shutdown", () => talk?.stop(true));
}
