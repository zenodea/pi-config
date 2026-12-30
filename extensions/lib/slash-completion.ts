import type { Theme } from "@earendil-works/pi-coding-agent";
import { type AutocompleteProvider, getCapabilities, hyperlink, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { type Chip, type DraftFiles, rememberFile } from "./file-chips.ts";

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

export function highlightSlashRow(theme: Theme | undefined, row: string, text: string, start: number, length: number, pad: number, chips: Chip[] = []): string {
	let painted = "", col = 0;
	const tokens: { start: number; label: string; url?: string }[] = [...chips];
	for (const match of text.matchAll(promptTokens)) tokens.push({ start: match.index, label: match[0] });
	if (chips.length) tokens.sort((a, b) => a.start - b.start);
	for (const { start: at, label, url } of tokens) {
		if (at >= start + length) break;
		const from = Math.max(start, at);
		const to = Math.min(start + length, at + label.length);
		if (from >= to) continue;
		const x = pad + visibleWidth(text.slice(start, from));
		const size = visibleWidth(text.slice(from, to));
		if (x < col) continue;
		const color = url || /^(?:\/\/|"?\.\/)/.test(label) ? "mdLink" : "accent";
		let part = sliceByColumn(row, x, size);
		if (theme) part = theme.fg(color, part);
		painted += sliceByColumn(row, col, x - col) + (url && getCapabilities().hyperlinks ? hyperlink(part, url) : part);
		col = x + size;
	}
	// Include zero-width cursor markers, even at the very end of the row.
	return painted ? painted + sliceByColumn(row, col, Infinity) : row;
}

export function slashCompletion(current: AutocompleteProvider, descend: () => void, cwd: string, files: DraftFiles): AutocompleteProvider {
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
			const directory = item.label.endsWith("/");
			const text = lines[line] ?? "";
			const token = draftSlash(text.slice(0, col), line);
			const search = prefix.startsWith("@") && item.value.startsWith("@");
			const command = /^\/[^/]*$/.test(prefix) || /^\s*\/[^/\s]+\s/.test(text.slice(0, col));
			if (directory && (search || /^"?\.\//.test(prefix) || !command && prefix.includes("/"))) descend();
			if (search || !command && !directory) {
				let path = search ? item.value.slice(1) : item.value;
				// Newer Pi removes its own @ trigger. On older Pi, don't turn a filename into a command.
				if (search && !("trigger" in item)) {
					if (path.startsWith("!")) path = `./${path}`;
					if (/^\/[^/]+$/.test(path)) path = `"${path}"`;
					item = { ...item, value: path };
				}
				if (!directory && !/^\s*!/.test(lines.join("\n"))) {
					rememberFile(path, cwd);
					files.add(lines.slice(0, line).reduce((n, row) => n + row.length + 1, col - prefix.length), path);
				}
			}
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
