// Keep Pi's shell, permissions, live output and structured results. Only budget the text sent to the model.
import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";

const INLINE = 30_000;
const PREVIEW = 2_000;

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		// Don't replace another extension's shell or enable bash in a restricted session.
		if (!pi.getAllTools().some((t) => t.name === "bash" && t.sourceInfo.source === "builtin")) return;
		const { shellPath, shellCommandPrefix } = pi.getSettings();
		const bash = createBashToolDefinition(ctx.cwd, { shellPath, commandPrefix: shellCommandPrefix });
		pi.registerTool({
			...bash,
			defaultActive: false,
			description: `Run bash in cwd. Above ${INLINE} characters: ${PREVIEW}-character head/tail preview plus full log path.`,
			promptGuidelines: [
				...(bash.promptGuidelines ?? []),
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
				const result = await bash.execute(id, args, signal, onUpdate, context);
				// The native display can already be missing the beginning. Pi's structured output
				// keeps both ends (up to 1 MiB), and its own spill file holds the complete stream.
				const data = result.structuredContent as { output: string; exit_code: number } | undefined;
				if (!data || result.details?.fullOutputError) return result;
				const limit = maxChars ?? INLINE;
				const status = result.isError ? `\n\nCommand exited with code ${data.exit_code}` : "";
				// Count Unicode characters only when we might need to cut the string.
				const chars = data.output.length > limit ? Array.from(data.output) : undefined;
				if (!chars || chars.length <= limit) {
					if (!maxChars || !result.details?.truncation) return result;
					return { ...result, content: [{ type: "text", text: data.output + status }], details: undefined };
				}

				let path = result.details?.fullOutputPath;
				if (!path) {
					path = join(tmpdir(), `pi-bash-${randomUUID()}.log`);
					try {
						await writeFile(path, data.output, { flag: "wx", mode: 0o600 });
					} catch (error) {
						// Never discard output if the model can't retrieve it later.
						return { ...result, content: [...result.content, { type: "text", text: `Could not save the full output: ${error}` }] };
					}
				}
				const budget = maxChars ?? PREVIEW;
				const head = chars.slice(0, Math.ceil(budget / 2)).join("");
				const tail = chars.slice(chars.length - Math.floor(budget / 2)).join("");
				const text = `${head}\n\n[... truncated. Full output: ${path}]\n\n${tail}${status}`;
				return { ...result, content: [{ type: "text", text }], details: { fullOutputPath: path } };
			},
		});
	});
}
