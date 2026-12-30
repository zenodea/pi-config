// Keep Pi's shell, permissions, live output and structured results. Only budget the text sent to the model.
import { createBashToolDefinition, DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { scratch } from "./lib/scratch.ts";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Type } from "typebox";

const INLINE = 30_000;
const PREVIEW = 2_000;

export default function (pi: ExtensionAPI) {
	let owned: ReturnType<typeof scratch> | undefined;
	pi.on("session_shutdown", () => { owned?.close(); owned = undefined; });
	pi.on("session_start", (_event, ctx) => {
		// Don't replace another extension's shell or enable bash in a restricted session.
		if (!pi.getAllTools().some((t) => t.name === "bash" && t.sourceInfo.source === "builtin")) return;
		const { shellPath, shellCommandPrefix } = pi.getSettings();
		// A worker's parent owns its TMPDIR so an idle restart keeps the same files.
		const folder = () => process.env.PI_WORKER_ID ? tmpdir() : (owned ??= scratch()).path;
		const bash = createBashToolDefinition(ctx.cwd, { shellPath, commandPrefix: shellCommandPrefix,
			spawnHook: spawn => ({ ...spawn, env: { ...spawn.env, TMPDIR: folder() } }),
		});
		pi.registerTool({
			...bash,
			defaultActive: false,
			description: `Run bash in cwd. Above ${INLINE} characters: ${PREVIEW}-character head/tail preview plus full log path.`,
			promptGuidelines: [
				...(bash.promptGuidelines ?? []),
				"Put temporary files in $TMPDIR, not in /tmp itself. It is yours alone and is deleted when the session ends, so move what should stay.",
				"Target read ranges and web sections. For noisy bash calls use maxChars (e.g. 3000), diff --stat first, or a test runner's quiet mode. Keep errors and exit status; inspect saved logs instead of rerunning.",
			],
			parameters: Type.Object({
				...bash.parameters.properties,
				maxChars: Type.Optional(Type.Integer({
					minimum: 1,
					maximum: 128_000,
					description: "Inline budget; if exceeded, split it between both ends.",
				})),
			}),
			async execute(id, { maxChars, ...args }, signal, onUpdate, context) {
				// Pi writes native spill files in the host's tmpdir. On abort or timeout
				// only the structured progress event (not the exception) identifies it.
				const moveSpill = async (previous: string) => {
					if (!owned) return previous;
					const path = join(owned.path, basename(previous));
					try { await rename(previous, path); return path; }
					catch { return previous; } // Preserve the usable path if the move fails.
				};
				let spill: string | undefined;
				const result = await bash.execute(id, args, signal, update => {
					spill = update.details?.fullOutputPath ?? spill;
					onUpdate?.(update);
				}, context).catch(async error => {
					if (spill && error instanceof Error) {
						const path = await moveSpill(spill);
						error.message = error.message.replaceAll(spill, () => path);
					}
					throw error;
				});
				// The native display can already be missing the beginning. Pi's structured output
				// keeps both ends (up to 1 MiB), and its own spill file holds the complete stream.
				const data = result.structuredContent as { output: string; exit_code: number; full_output_path?: string } | undefined;
				if (!data || result.details?.fullOutputError) return result;
				if (owned && result.details?.fullOutputPath) {
					const previous = result.details.fullOutputPath;
					const path = await moveSpill(previous);
					result.details.fullOutputPath = data.full_output_path = path;
					for (const part of result.content) if (part.type === "text") part.text = part.text.replace(previous, () => path);
				}
				const limit = maxChars ?? INLINE;
				const status = result.isError ? `\n\nCommand exited with code ${data.exit_code}` : "";
				const truncated = result.details?.truncation;
				if (!truncated && data.output.length <= limit) return result;
				const chars = Array.from(data.output);
				const fits = chars.length <= limit;
				if (fits && !truncated) return result;
				if (fits && maxChars) return { ...result, content: [{ type: "text", text: data.output + status }], details: undefined };

				let path = result.details?.fullOutputPath;
				if (!path) {
					path = join(folder(), `pi-bash-${randomUUID()}.log`);
					try {
						await writeFile(path, data.output, { flag: "wx", mode: 0o600 });
					} catch (error) {
						// Never discard output if the model can't retrieve it later.
						return { ...result, content: [...result.content, { type: "text", text: `Could not save the full output: ${error}` }] };
					}
				}
				const linesOnly = fits && truncated?.truncatedBy === "lines" && truncated.totalBytes <= DEFAULT_MAX_BYTES;
				const units = linesOnly ? data.output.replace(/\n$/, "").split("\n") : chars;
				const budget = linesOnly ? DEFAULT_MAX_LINES : maxChars ?? PREVIEW;
				const head = units.slice(0, Math.ceil(budget / 2)).join(linesOnly ? "\n" : "");
				const tail = units.slice(units.length - Math.floor(budget / 2)).join(linesOnly ? "\n" : "");
				const text = `${head}\n\n[... truncated. Full output: ${path}]\n\n${tail}${status}`;
				return { ...result, content: [{ type: "text", text }], details: { fullOutputPath: path } };
			},
		});
	});
}
