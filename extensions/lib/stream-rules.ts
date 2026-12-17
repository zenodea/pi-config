import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { CONFIG_DIR_NAME, type ExtensionContext, generateUnifiedPatch, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

type Target = { tool: string; path?: string; sources: string[]; replacement?: number };
export type Rule = {
	id: string;
	scope: string;
	targets: { tool: string; glob?: string }[];
	patterns: string[];
	regex?: RegExp[];
	body: string;
	disabled?: boolean;
};

// Only this fixed expression runs. A pathological regex must not hang the whole Pi process.
const test = new Script("patterns.findIndex(pattern => pattern.test(source))");
const match = (patterns: RegExp[], source: string): number => test.runInNewContext({ patterns, source }, { timeout: 50 });

export function parseRule(id: string, markdown: string): Rule {
	const { frontmatter: meta, body } = parseFrontmatter(markdown);
	if (typeof meta.scope !== "string" || !body || body.length > 2000) throw Error("Expected a scope and a short correction");
	if (Object.keys(meta).some(key => !["scope", "condition", "astCondition"].includes(key))) throw Error("Unknown rule field");
	const targets = meta.scope.split(",").map(part => {
		const scope = part.trim();
		if (scope === "text" || scope === "tool:bash") return { tool: scope === "text" ? "text" : "bash" };
		const found = /^tool:(edit|write)(?:\(([\w./?*+-]{1,160})\))?$/.exec(scope);
		const glob = found?.[2];
		if (!found || glob?.startsWith("/") || glob?.split("/").includes("..")) throw Error(`Invalid scope: ${scope}`);
		return { tool: found[1], glob };
	});
	if (("condition" in meta) === ("astCondition" in meta)) throw Error("Specify either condition or astCondition");
	const value = meta.condition ?? meta.astCondition;
	const patterns = Array.isArray(value) ? value : [value];
	if (!patterns.length || patterns.length > 8 || patterns.some(p => typeof p !== "string" || !p.trim() || p.length > 256)) throw Error("Expected 1–8 short patterns");
	let regex: RegExp[] | undefined;
	if ("condition" in meta) {
		regex = patterns.map(p => new RegExp(p, "m"));
		if (match(regex, "") >= 0) throw Error("A condition must not match an empty string");
	} else if (targets.some(t => t.tool === "text" || t.tool === "bash")) throw Error("astCondition needs edit or write");
	return { id, scope: meta.scope, targets, patterns, regex, body };
}

export async function proposal(text: string, origin: string) {
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw Error("The model did not return a JSON rule");
	}
	if (!data || typeof data !== "object") throw Error("Expected a rule object");
	const { name, scope, message, condition, astCondition } = data;
	const key = "condition" in data ? "condition" : "astCondition";
	const pattern = condition ?? astCondition;
	if (typeof name !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(name) || name === "adhd" ||
		Object.keys(data).some(k => !["name", "scope", "message", key].includes(k)) ||
		![scope, message, pattern].every(v => typeof v === "string" && v.trim() && v.length <= 320 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v))) {
		throw Error("No valid rule proposed. Give an example and a specific correction.");
	}
	const markdown = `---\nscope: ${JSON.stringify(scope)}\n${key}: ${JSON.stringify(pattern)}\n---\n${message}\n`;
	const rule = parseRule(`${origin}/${name}`, markdown);
	for (const { tool, glob } of rule.targets) {
		if ((tool === "edit" || tool === "write") && (!glob || !/[\w-]/.test(glob))) throw Error("Proposed rule needs a specific path glob");
		if (!rule.regex) {
			const { astLanguage, matchesAst } = await import("./ast.ts");
			if (!glob || !astLanguage(glob)) throw Error("AST rules need a glob with a supported ast-grep extension");
			await matchesAst(glob, "example", pattern);
		}
	}
	return { name, markdown, rule };
}

export function ruleDir(ctx: ExtensionContext, project: boolean): string {
	if (!project) {
		// install.sh links the agent's rules directory into pi-config. Show the real destination before saving.
		const dir = join(getAgentDir(), "rules");
		return lstatSync(dir, { throwIfNoEntry: false }) ? realpathSync(dir) : dir;
	}
	if (!ctx.isProjectTrusted()) throw Error("Project is not trusted");
	const config = join(ctx.cwd, CONFIG_DIR_NAME);
	const dir = join(config, "rules");
	for (const path of [config, dir]) {
		if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error(`Refusing project symlink: ${path}`);
	}
	return dir;
}

export function loadRules(ctx: ExtensionContext): Rule[] {
	const rules: Rule[] = [];
	for (const project of ctx.isProjectTrusted() ? [true, false] : [false]) {
		const origin = project ? "project" : "global";
		try {
			const dir = ruleDir(ctx, project);
			for (const file of readdirSync(dir, { withFileTypes: true })) {
				if (!file.isFile() || file.name === "adhd.md" || !/^[\w.-]+\.md$/.test(file.name)) continue;
				const id = `${origin}/${basename(file.name, ".md")}`;
				try {
					const text = readFileSync(join(dir, file.name), "utf8");
					const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
					if (header && /^(?:astCondition|condition):/m.test(header)) rules.push(parseRule(id, text));
				} catch (err) {
					ctx.ui.notify(`Skipping ${id}: ${err}`, "warning");
				}
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") ctx.ui.notify(`Skipping ${origin} rules: ${err}`, "warning");
		}
	}
	return rules;
}

// Pi's zero-context patch keeps consecutive new lines together, even when oldText includes unrelated context.
export function changedLines({ oldText, newText }: { oldText: string; newText: string }): string[] {
	const lines = (text: string) => text.replace(/\r\n?/g, "\n") + "\n";
	const patch = generateUnifiedPatch("edit", lines(oldText), lines(newText), 0);
	return patch.split("\n@@ ").slice(1).map(hunk => hunk.split("\n").filter(line => line.startsWith("+")).map(line => line.slice(1)).join("\n"));
}

// Pi's tool path resolver is internal. Decode URLs before matching cwd-relative globs, just as edit and write do.
function toolPath(cwd: string, input: string) {
	const path = input.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").replace(/^@/, "");
	const local = path.startsWith("file://") ? fileURLToPath(path) : path.replace(/^~(?=\/|$)/, homedir());
	return relative(cwd, resolve(cwd, local));
}

export async function correction(rules: Rule[], target: Target, ctx: ExtensionContext): Promise<string | undefined> {
	const { tool, sources } = target;
	const path = target.path && toolPath(ctx.cwd, target.path);
	for (const rule of rules) {
		try {
			if (rule.disabled || !rule.targets.some(t => t.tool === tool && (!t.glob || (path && matchesGlob(t.glob.includes("/") ? path : basename(path), t.glob))))) continue;
			for (const source of sources) {
				if (!source) continue;
				let found: number;
				if (rule.regex) found = match(rule.regex, source);
				else {
					const { matchesAst } = await import("./ast.ts");
					found = -1;
					for (const [index, pattern] of rule.patterns.entries()) {
						if (await matchesAst(path!, source, pattern, ctx.signal)) { found = index; break; }
					}
				}
				if (found >= 0) {
					const where = `${tool}${path ? ` ${path}` : ""}${target.replacement ? ` (replacement ${target.replacement})` : ""}`;
					return `${rule.id}: ${where} matched ${JSON.stringify(rule.patterns[found])}. ${rule.body}`;
				}
			}
		} catch (err) {
			if (ctx.signal?.aborted) return;
			// These are coaching rules, not permissions. A broken matcher must not prevent other checks or work.
			rule.disabled = true;
			ctx.ui.notify(`Disabled ${rule.id} until reload: ${err}`, "warning");
		}
	}
}
