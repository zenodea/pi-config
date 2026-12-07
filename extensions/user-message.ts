/**
 * User message - what I sent, as a thin accent bar and bold text:
 *
 *   │ Check both paths.
 *
 * No background and no padding rows, so a prompt reads as a line of the
 * transcript rather than a box. pinned-prompt.ts finds a message by this bar.
 */

import { type ExtensionAPI, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { liveTheme, userBar } from "./lib/live.ts";
import { parseSent, sentLines } from "./lib/notes.ts";

const ORIGINAL = Symbol.for("dotfiles.pi.user-message.original");
const NOTES = Symbol.for("dotfiles.pi.user-message.notes");
const ZONE_START = "\x1b]133;A\x07";
const ZONE_END = "\x1b]133;B\x07\x1b]133;C\x07";
// The marks pi puts before a row so a terminal knows where a prompt starts and ends.
const MARKS = /^(?:\x1b\]133;[A-Z][^\x07]*\x07)*/;
const BACKGROUND = /\x1b\[48;[0-9;:]*m|\x1b\[49m/g;
const STYLE = /\x1b\[[0-9;:]*m/g;
const TRAILING = /(?:\s|\x1b\[[0-9;:]*m)+$/;

/** The first of my messages drawn since the session started: the top of the transcript. */
let top: unknown;

function patch() {
	const prototype = UserMessageComponent?.prototype as any;
	if (typeof prototype?.render !== "function") return;
	const render: (width: number) => readonly string[] = (prototype[ORIGINAL] ??= prototype.render);

	prototype.render = function (width: number): readonly string[] {
		const theme = liveTheme();
		if (!theme || width < 4) return render.call(this, width);
		if (this[NOTES] === undefined) {
			const sent = parseSent(this.text ?? "");
			this[NOTES] = sent?.notes ?? null;
			if (sent) {
				this.text = sent.rest;
				this.rebuild();
			}
		}
		const pad: number = this.outputPad ?? 1;
		// pi's rows: a padding row, the text on a background, a padding row. Keep the text.
		const rows = render.call(this, width - 2 + pad).map((line) => {
			const marks = MARKS.exec(line)![0];
			const text = line.slice(marks.length).replace(BACKGROUND, "").replace(TRAILING, "");
			const indent = new RegExp(`^((?:\\x1b\\[[0-9;:]*m)*) {0,${pad}}`);
			return { marks, text: text.replace(indent, "$1"), blank: !text.replace(STYLE, "").trim() };
		});
		const bar = userBar(theme);
		const notes = this[NOTES] ? sentLines(theme, this[NOTES], width, bar) : [];
		const first = rows.findIndex((row) => !row.blank);
		if (first === -1 && !notes.length) return render.call(this, width);
		const last = rows.findLastIndex((row) => !row.blank);
		const body = first === -1 ? [] : rows.slice(first, last + 1).map((row) => `${bar}\x1b[1m${row.text.replaceAll("\x1b[0m", "\x1b[0m\x1b[1m")}\x1b[0m`);
		const lines = notes.length && body.length ? [...notes, bar.trimEnd(), ...body] : [...notes, ...body];
		// The marks of the rows that were dropped move to the rows that stay.
		const start = !rows.length ? ZONE_START : first === -1 ? rows[0]!.marks : rows.slice(0, first + 1).map((row) => row.marks).join("");
		const end = !rows.length ? ZONE_END : first === -1 ? rows.slice(1).map((row) => row.marks).join("") : rows.slice(last + 1).map((row) => row.marks).join("") + (last > first ? rows[last]!.marks : "");
		lines[0] = start + lines[0];
		lines[lines.length - 1] = end + lines[lines.length - 1];
		// A blank row sets a message apart from what came before; the first message has nothing before it.
		top ??= this;
		return top === this ? lines : ["", ...lines];
	};
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		top = undefined;
		patch();
	});
}
