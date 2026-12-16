import { CURSOR_MARKER } from "@earendil-works/pi-tui";

/** Before retiring a worker, ask the other editors about drafts outside Pi's main prompt. */
export const CHECK_DRAFTS = "dotfiles.pi.check-drafts";

const ROWS = 5;
// The frame has a border and a space on each side; Pi needs two cells for a wide glyph and one for the cursor.
export const draftWidth = (width: number) => Math.max(3, width - 4);

/** Chat and comment boxes supply their own borders. Pi wraps and paints the editable rows. */
export class DraftViewport {
	first = 0;

	body(frame: readonly string[]): string[] {
		const rows = frame.slice(1, -1);
		const cursor = rows.findIndex(row => row.includes(CURSOR_MARKER));
		if (cursor >= 0) this.first = Math.min(cursor, Math.max(this.first, cursor - ROWS + 1));
		this.first = Math.min(this.first, Math.max(0, rows.length - ROWS));
		return rows.slice(this.first, this.first + ROWS);
	}
}

/** Keep whole terminal pastes editable in small drafts, rather than folding them into Pi paste markers. */
export function draftPaste(data: string): string | undefined {
	if (data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) {
		// Some terminals send tabs and line breaks as CSI-u Ctrl+letter even inside a paste.
		return data.slice(6, -6).replace(/\x1b\[(\d+);5u/g, (raw, code: string) => {
			const n = Number(code);
			return (n >= 65 && n <= 90) || (n >= 97 && n <= 122) ? String.fromCharCode(n & 31) : raw;
		}).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
	}
}
