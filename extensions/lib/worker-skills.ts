/**
 * The skills of one subagent: what its profile's `skills:` line names, found as folders on this machine.
 *
 * Such a child is offered these skills and no others. A pi child is started with only them. The other
 * programs cannot be started with a chosen few, so their own list is switched off (guest.ts) and this
 * one is written into their role prompt, with copies of the skills in the child's own folder.
 */

import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

export interface Skill {
	name: string;
	description: string;
	dir: string;
	/** Marked disable-model-invocation: pi offers it to nobody by itself. */
	hidden: boolean;
	/** Its front matter is not valid YAML (often a colon in the description), so pi does not load it. */
	broken: boolean;
}

export function projectSkills(cwd: string): string[] {
	const folders = [join(cwd, ".pi/skills"), join(cwd, ".agents/skills")];
	for (let dir = cwd; ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git"))) return folders;
		if (dirname(dir) === dir) return folders.slice(0, 2);
		folders.push(join(dirname(dir), ".agents/skills"));
	}
}

const isSkill = (dir: string) => existsSync(join(dir, "SKILL.md"));
const home = (path: string) => (path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path);

function read(dir: string): Skill {
	const text = readFileSync(join(dir, "SKILL.md"), "utf8");
	const skill = { name: basename(dir), dir };
	try {
		const { frontmatter } = parseFrontmatter(text);
		const description = typeof frontmatter.description === "string" ? frontmatter.description.replace(/\s+/g, " ").trim() : "";
		return { ...skill, description, hidden: frontmatter["disable-model-invocation"] === true, broken: !description };
	} catch {
		return { ...skill, description: /^description:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "", hidden: /^disable-model-invocation:\s*true\s*$/m.test(text), broken: true };
	}
}

/**
 * The skills that `wanted` names: a skill's folder name, a start with * ("emil-*"), or a path.
 * A start with * leaves out the skills marked for use only when a person asks; named in full, they count.
 * The first of `folders` that has a name wins. What is nowhere comes back in `missing`.
 */
export function findSkills(wanted: string[], folders: string[], cwd: string): { found: Skill[]; missing: string[] } {
	const found = new Map<string, Skill>();
	const missing: string[] = [];
	for (const one of wanted) {
		let dirs: string[];
		if (/[/\\]/.test(one)) {
			dirs = [resolve(cwd, home(one))];
		} else if (one.endsWith("*")) {
			dirs = folders.flatMap((folder) => {
				try {
					return readdirSync(resolve(cwd, home(folder))).filter((name) => name.startsWith(one.slice(0, -1))).sort().map((name) => resolve(cwd, home(folder), name));
				} catch {
					return [];
				}
			});
		} else {
			dirs = folders.map((folder) => resolve(cwd, home(folder), one)).filter(isSkill).slice(0, 1);
		}
		dirs = dirs.filter(isSkill);
		if (!dirs.length) missing.push(one);
		for (const dir of dirs) {
			if (found.has(basename(dir))) continue;
			const skill = read(dir);
			if (!(skill.hidden && one.endsWith("*"))) found.set(skill.name, skill);
		}
	}
	return { found: [...found.values()], missing };
}

/** Copies the skills into `into`, where a program that may only read its own folders can read them. */
export function copySkills(skills: Skill[], into: string): Skill[] {
	return skills.map((skill) => {
		const dir = join(into, skill.name);
		cpSync(skill.dir, dir, { recursive: true, dereference: true });
		return { ...skill, dir };
	});
}

/** Emil's router already lists the detailed use cases. Keep the full instructions in each file. */
export function skillSummary(skill: { name: string; description: string }) {
	return skill.name.startsWith("emil-") ? skill.description.split(/(?<=\.)\s/, 1)[0]! : skill.description;
}

/** What a child is told about skills that its program does not offer by itself. */
export function skillList(skills: Skill[]): string {
	if (!skills.length) return "";
	const listed = skills.map((skill) => `- ${skill.name}${skill.description ? `: ${skillSummary(skill)}` : ""}\n  ${join(skill.dir, "SKILL.md")}`);
	return `\n<profile_skills>\nSkills are instructions for a kind of work. You have these. When one fits what you are doing, read its SKILL.md first and follow it; paths in it are relative to its folder. Where a skill names another one, look it up here.\n${listed.join("\n")}\n</profile_skills>\n`;
}
