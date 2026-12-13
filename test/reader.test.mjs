import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences as plain } from "@earendil-works/pi-tui";
import { BODY_MARK, paintColumns, Reader } from "../extensions/lib/reader.ts";

const body = text => BODY_MARK + text;
const mark = "\x1b]133;A\x07", fence = "\x1b[34m```\x1b[39m";

test("vertical steps count readable lines; page motions and jumps never land on separators", () => {
	const rows = ["", body("   Alpha."), "\x1b[31m  \x1b[39m", "  ", body("Beta."), mark, body(fence), "", body("x"), "", body(fence), "", mark];
	const r = new Reader();
	r.start(rows, 0, 1);
	r.move(rows, "gg");
	assert.deepEqual(r.cursor, { row: 1, col: 3 });
	r.move(rows, "j", 2);
	assert.deepEqual(r.cursor, { row: 8, col: 0 });
	r.move(rows, "j");
	assert.equal(r.cursor.row, 8);
	r.move(rows, "k");
	assert.deepEqual(r.cursor, { row: 4, col: 3 });
	r.page(rows, -2);
	assert.equal(r.cursor.row, 1);
	r.page(rows, 4);
	assert.equal(r.cursor.row, 8);
	r.page(rows, 999);
	assert.equal(r.cursor.row, 8);
	for (const key of ["}", ")"]) {
		r.move(rows, "gg");
		r.move(rows, key, key === "}" ? 2 : 1);
		assert.equal(r.cursor.row, 8);
		r.move(rows, key);
		assert.equal(r.cursor.row, 8);
	}
});

test("a transcript with nothing to read has no reading cursor", () => {
	const r = new Reader();
	for (const rows of [[], [mark, "● Thought (5s)", "Ran export", "◉ chat · reply from export-queue", body("   "), body("│"), body("└────┘")]]) {
		r.start(rows, 0, 20);
		assert.equal(r.active, false);
		for (const key of ["j", "gg", "G"]) r.move(rows, key);
		assert.equal(r.active, false);
	}
});

const theme = { getFgAnsi: () => "\x1b[38;2;255;150;0m", getBgAnsi: () => "\x1b[48;2;0;0;0m" };

// Read the background at each printed character, not just the presence of a color code.
function highlighted(line) {
	let lit = false, text = "";
	for (const part of line.split(/(\x1b\[[\d;]*m)/)) {
		if (part.startsWith("\x1b[48;")) lit = true;
		else if (part === "\x1b[49m" || part === "\x1b[0m") lit = false;
		else if (!part.startsWith("\x1b[") && lit) text += part;
	}
	return plain(text);
}

test("braces highlight the entire destination paragraph without gaps; brackets return to sentences", () => {
	const rows = ["Intro. Still intro.", "", "  First sentence.   \x1b[31mNext\x1b[0m one", "  wraps here. Last one.   ", "", "After."].map(body);
	const r = new Reader();
	const painted = () => {
		const out = r.paint(rows, rows, { rect: { x: 0, y: 0, height: rows.length } }, 0, theme);
		assert.deepEqual(out.map(plain), rows.map(plain));
		return out.map(highlighted);
	};
	r.start(rows, 0, 1);
	assert.deepEqual(painted(), ["Intro.", "", "", "", "", ""]);
	r.move(rows, "}");
	assert.deepEqual(painted(), ["", "", "First sentence.   Next one", "wraps here. Last one.", "", ""]);
	assert.equal(r.text(rows), "First sentence.   Next one wraps here. Last one.");
	r.move(rows, "]");
	assert.deepEqual(painted(), ["", "", "Next one", "wraps here.", "", ""]);
	assert.equal(r.text(rows), "Next one wraps here.");
	r.move(rows, "{", 2);
	assert.equal(painted()[0], "Intro. Still intro.");
	r.move(rows, "["); // even at the boundary, switch the highlight back
	assert.equal(painted()[0], "Intro.");
});

test("ending a highlight after orange inline code restores the background, not yellow padding", () => {
	const highlight = "\x1b[48;2;102;50;73m", original = "\x1b[48;5;17m";
	for (const fg of ["\x1b[38;2;255;131;43m", "\x1b[38;5;43m"]) {
		for (const bg of ["", original]) {
			const line = `${bg}${fg}[\x1b[39m and ${fg}]\x1b[39m.    `;
			const painted = paintColumns(line, 0, 8, highlight);
			assert.equal(plain(painted), "[ and ].    ");
			assert.ok(painted.includes(`.${bg || "\x1b[49m"}`), "restore the row's own background at the period");
			assert.ok(!painted.includes("\x1b[43m"));
		}
	}
});

test("wide glyphs survive the cursor and don't shift the next sentence's highlight", () => {
	const rows = [body("🙂 Ready. Next sentence.")];
	const r = new Reader();
	r.start(rows, 0, 1);
	r.move(rows, "l"); // second column of the emoji
	assert.equal(plain(r.paint(rows, rows, { rect: { x: 0, y: 0, height: 1 } }, 0, theme)[0]), plain(rows[0]));
	r.move(rows, "]");
	assert.equal(r.text(rows), "Next sentence.");
	r.page([""], 3); // the transcript changed while reading
	assert.equal(r.active, false);
});

test("table separators are skipped and neighboring cells are not tinted", () => {
	const rows = ["┌───┬───┐", "│ A │ B │", "│   │   │", "│ C │   │", "└───┴───┘"].map(body);
	const r = new Reader();
	r.start(rows, 0, 1);
	r.move(rows, "gg");
	r.move(rows, "j");
	assert.equal(r.cursor.row, 3);
	r.move(rows, "k");
	assert.equal(r.cursor.row, 1);
	const row = r.paint(rows, rows, { rect: { x: 0, y: 0, height: 5 } }, 0, theme)[1];
	assert.ok(row.endsWith(" │ B │"));
});
