import type { Theme } from "@earendil-works/pi-coding-agent";
import { type AutocompleteProvider, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";

export const slashAtCursor = /(?:^|\s)(\/\/\S*|\/[^/\s]*)$/u;

// Leave a real first-line command (including its argument completer) to pi.
export function draftSlash(before: string, line: number): string | undefined {
	const token = before.match(slashAtCursor)?.[1];
	if (token?.startsWith("//")) return token;
	if (line === 0 && before.trimStart().startsWith("/")) return undefined;
	return token;
}

// Match against the logical line, not the wrapped display row: a URL split at / is still a URL.
const promptTokens = /(?<!\S)("\.\/[^"\n]*"?|(?:\/\/|\.\/)[^\s"]*|\/[\p{L}\p{N}_:.\-]*(?=\s|$))/gu;

export function highlightSlashRow(theme: Theme, row: string, text: string, start: number, length: number, pad: number): string {
	let painted = "", col = 0;
	for (const match of text.matchAll(promptTokens)) {
		if (match.index >= start + length) break;
		const from = Math.max(start, match.index);
		const to = Math.min(start + length, match.index + match[0].length);
		if (from >= to) continue;
		const x = pad + visibleWidth(text.slice(start, from));
		const size = visibleWidth(text.slice(from, to));
		const color = /^(?:\/\/|"?\.\/)/.test(match[0]) ? "mdLink" : "accent";
		painted += sliceByColumn(row, col, x - col) + theme.fg(color, sliceByColumn(row, x, size));
		col = x + size;
	}
	// Include zero-width cursor markers, even at the very end of the row.
	return painted ? painted + sliceByColumn(row, col, Infinity) : row;
}

export function slashCompletion(current: AutocompleteProvider, descend: () => void): AutocompleteProvider {
	return {
		triggerCharacters: current.triggerCharacters,
		async getSuggestions(lines, line, col, options) {
			const token = draftSlash((lines[line] ?? "").slice(0, col), line);
			if (!token) return current.getSuggestions(lines, line, col, options);
			// Ask pi's own provider: //src behaves like ./src, not /src on the filesystem.
			const query = token.startsWith("//") ? `.${token.slice(1)}` : token;
			const found = await current.getSuggestions([query], 0, query.length, { ...options, force: false });
			return found?.prefix === query ? found : null;
		},
		applyCompletion(lines, line, col, item, prefix) {
			if (/^"?\.\//.test(prefix) && item.label.endsWith("/")) descend();
			const text = lines[line] ?? "";
			const token = draftSlash(text.slice(0, col), line);
			if (!token) return current.applyCompletion(lines, line, col, item, prefix);
			// Complete just the token as if it started the prompt; keep all surrounding text.
			// For files the ./ prefix also tells pi that Enter selects rather than submits.
			const start = col - token.length;
			// A command completion supplies its own trailing space.
			const suffix = text.slice(col + (token === prefix && text[col] === " " ? 1 : 0));
			const result = current.applyCompletion([prefix + suffix], 0, prefix.length, item, prefix);
			const next = [...lines];
			next[line] = text.slice(0, start) + result.lines[0];
			return { lines: next, cursorLine: line, cursorCol: start + result.cursorCol };
		},
		shouldTriggerFileCompletion(lines, line, col) {
			return !!draftSlash((lines[line] ?? "").slice(0, col), line) || (current.shouldTriggerFileCompletion?.(lines, line, col) ?? true);
		},
	};
}
