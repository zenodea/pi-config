/** Search one code file and preview an ast-grep rewrite. All content goes through Pi's guarded tools. */
import { createHmac, randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { DEFAULT_MAX_BYTES, type ExtensionAPI, truncateHead } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { astLanguage, findAst } from "./lib/ast.ts";
import { literalPaths, toolPath } from "./lib/tool-path.ts";

function target(cwd: string, input: string) {
	const root = realpathSync(cwd);
	const path = toolPath(root, input, "ast");
	if (!astLanguage(path)) throw new Error("No bundled ast-grep language for this file extension.");
	if (/[\\/](?:\.env(?:\.[^\\/]*)?|\.ssh|\.aws|\.gnupg|\.git)(?:[\\/]|$)/i.test(path)) throw new Error("Blocked: protected path.");
	// Older Pi versions normalize spaces even in the absolute path passed to read.
	const local = relative(root, path);
	if (isAbsolute(local) || /^\.\.[\\/]/.test(local) || /[\r\n\t]/.test(path) || (!literalPaths && /[^\S ]/.test(input + path)) || realpathSync(path) !== path) {
		throw new Error("ast needs a file inside the working directory without symlinks or unusual whitespace.");
	}
	const stat = statSync(path, { bigint: true });
	if (!stat.isFile() || stat.nlink !== 1n || stat.size > DEFAULT_MAX_BYTES) throw new Error("ast needs a regular file without hard links, up to 50 KiB.");
	return { path, size: Number(stat.size), revision: `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}` };
}

// Pi edit requires unique, non-overlapping oldText. Only add context to
// duplicate snippets (e.g. the same call in a string), merging overlapping ranges.
function editsFor(source: string, changes: Awaited<ReturnType<typeof findAst>>) {
	const groups: { start: number; end: number; changes: typeof changes }[] = [];
	for (const change of changes) {
		let { start, end } = change;
		for (let n = 0; ; n++) {
			const snippet = source.slice(start, end);
			if (source.indexOf(snippet) === source.lastIndexOf(snippet)) break;
			if (n === 3) throw new Error("Repeated text needs more context. Use a more specific pattern.");
			start = start > 1 ? source.lastIndexOf("\n", start - (n ? 2 : 1)) + 1 : 0;
			end = source.indexOf("\n", end) + 1 || source.length;
		}
		const group = { start, end, changes: [change] };
		while (groups.length && groups.at(-1)!.end > group.start) {
			const previous = groups.pop()!;
			group.start = Math.min(previous.start, group.start);
			group.end = Math.max(previous.end, group.end);
			group.changes.unshift(...previous.changes);
		}
		groups.push(group);
	}
	return groups.map(({ start, end, changes }) => {
		const oldText = source.slice(start, end);
		let newText = oldText;
		for (const change of changes.toReversed()) newText = newText.slice(0, change.start - start) + change.inserted + newText.slice(change.end - start);
		return { oldText, newText };
	});
}

export default function (pi: ExtensionAPI) {
	const key = randomBytes(32);
	pi.registerTool({
		name: "ast",
		label: "AST",
		description: "Match syntax in one local file (29 ast-grep languages inferred by extension; 50 KiB / 2000 lines, 100 matches). With edit enabled, supply replacement to preview changes, then repeat with the returned apply token. No symbol resolution.",
		parameters: Type.Object({
			path: Type.String(),
			pattern: Type.String({ maxLength: 1024, description: "ast-grep pattern, e.g. console.log($$$ARGS). $X matches one node, $$$ARGS matches a sequence." }),
			replacement: Type.Optional(Type.String({ maxLength: 1024, description: "Template using captures, e.g. logger.info($$$ARGS)." })),
			apply: Type.Optional(Type.String({ description: "Token from a preview of this file, pattern and replacement." })),
		}),
		executionMode: "sequential",
		reachesTools: input => input.apply === undefined ? ["read"] : ["read", "edit"],
		async execute(id, { path: input, pattern, replacement, apply }, signal, _update, ctx) {
			if (!ctx.executeTool) throw new Error("Update Pi to use ast with read and edit permission checks.");
			if (apply !== undefined && replacement === undefined) throw new Error("apply requires the previewed replacement.");
			if (replacement !== undefined && !pi.getActiveTools().includes("edit")) throw new Error("ast is search-only while edit is disabled.");
			const { path, size, revision } = target(ctx.cwd, input);
			const call = async (name: "read" | "edit", edits?: ReturnType<typeof editsFor>) => {
				signal?.throwIfAborted();
				// Pi 1.7 and 1.10 pass the mutable tool_call input to execute after
				// approval. Both built-ins check their signal after reading input.path
				// and before file I/O. An override might not. This isn't a file lock.
				if (pi.getAllTools().find((t) => t.name === name)?.sourceInfo.source !== "builtin") throw new Error(`ast needs Pi's built-in ${name} tool.`);
				const stale = new AbortController();
				const childSignal = signal ? AbortSignal.any([signal, stale.signal]) : stale.signal;
				const expected = JSON.stringify(edits);
				let restore = () => {};
				const offCall = pi.on("tool_call", (event) => {
					if (event.parentToolCallId !== id || event.toolName !== name) return;
					const args: Record<string, unknown> = event.input;
					const field = Object.getOwnPropertyDescriptor(args, "path");
					if (!field || field.value !== path) throw new Error("ast target changed during approval.");
					Object.defineProperty(args, "path", {
						get() {
							// Never throw into a tool_result observer reading the
							// same object after our write. Only cancel this child operation.
							try {
								if (event.input !== args || JSON.stringify(args.edits) !== expected || target(ctx.cwd, input).revision !== revision) stale.abort();
							} catch {
								stale.abort();
							}
							return path;
						},
						set(value) {
							if (value !== path) throw new Error("ast target changed during approval.");
						},
					});
					restore = () => Object.defineProperty(args, "path", field);
				});
				try {
					const { result, isError } = await ctx.executeTool(name, edits ? { path, edits } : { path }, { signal: childSignal });
					if (isError && stale.signal.aborted) throw new Error("Stale ast target or edits. Preview the replacement again.");
					const block = result.content[0];
					if (isError) throw new Error(block?.type === "text" ? block.text : `${name} failed.`);
					return result;
				} finally {
					offCall();
					restore();
				}
			};
			const result = await call("read");
			const block = result.content[0];
			if (result.details?.truncation || block?.type !== "text" || /[\0\ufffd]/.test(block.text) || Buffer.byteLength(block.text) !== size) {
				throw new Error("ast needs a complete UTF-8 text file within Pi's read limits.");
			}
			const token = createHmac("sha256", key).update(JSON.stringify([path, revision, block.text, pattern, replacement])).digest("hex").slice(0, 20);
			if (apply !== undefined && apply !== token) throw new Error("Stale ast preview. Preview the replacement again.");
			const source = block.text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
			const matches = await findAst(path, source, pattern, replacement, signal);
			const changes = matches.filter((m) => m.inserted !== undefined && m.text !== m.inserted);
			const rows = matches.map(({ line, column, text, inserted }) => `${line}:${column} ${JSON.stringify(text)}${inserted === undefined ? "" : ` → ${JSON.stringify(inserted)}`}`);
			const output = truncateHead(rows.join("\n"));
			if (output.truncated) throw new Error("ast result exceeds 50 KiB. Narrow the pattern.");
			if (target(ctx.cwd, input).revision !== revision) throw new Error("File changed during ast search. Try again.");
			let status = `${matches.length} matches`;
			if (changes.length) {
				const edits = editsFor(source, changes);
				if (apply !== undefined) {
					await call("edit", edits);
					status = `Applied ${changes.length} changes`;
				} else status = `Preview: ${changes.length} changes. To apply, repeat with apply: ${token}`;
			} else if (replacement !== undefined) status += ", no changes";
			return { content: [{ type: "text", text: `${status}\n${output.content}` }], details: { matches: matches.length } };
		},
	});
}
