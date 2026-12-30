/**
 * Guests - the programs other than pi that a subagent can be: Claude Code, Codex and Antigravity.
 *
 * None of them has a pi extension, so each is started with the pi-chat command (chat-cli.ts) and
 * with hooks that run it. What differs is how each one takes its hooks, its role prompt and its
 * effort, and how it is woken while idle:
 *
 *   claude   --settings holds the hooks; a hook that waits wakes it by itself
 *   codex    -c holds the hooks for this session only. Codex asks the user to trust a hook once and
 *            remembers its text, so the text is the same for every child: who the child is comes from
 *            its environment instead. `codex queue` wakes it
 *   agy      loads hooks from a workspace folder's .agents/, so the child's own folder is added as one.
 *            It is woken by typing into its tab, only while its input line is empty
 *
 * A child whose profile names its skills sees only those. Each program's own list is switched off, for
 * this child only, and the profile's is written into the role prompt: claude is denied its Skill tool
 * (what the user types after / still works), codex leaves its list out, and agy, which has no such
 * switch, is given the names of the skills to leave out.
 *
 * Nothing is written into the user's own settings of any of them.
 */

import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copySkills, type Skill, skillList } from "./worker-skills.ts";

export const GUESTS = ["claude", "codex", "agy"] as const;
export type Guest = (typeof GUESTS)[number];
export const isGuest = (harness: string | undefined): harness is Guest => (GUESTS as readonly string[]).includes(harness ?? "");

/** The command a child that is not pi uses the chat with. */
const CHAT_CLI = fileURLToPath(new URL("./chat-cli.ts", import.meta.url));
/** How long a Claude Code child's watcher may wait for a message, in seconds: a day. */
const WATCH_SECONDS = 86_400;

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
/** A JSON string is also a TOML basic string, which is what codex -c takes. */
const toml = (text: string) => JSON.stringify(text);

/** The efforts the guests know start at low; pi has two below it. */
export const guestEffort = (effort: string | undefined) => (effort === "off" || effort === "minimal" ? "low" : effort);

/**
 * What a commit in a worktree writes to. It is in the main checkout's git folder, which codex keeps
 * read-only; that folder's hooks and config stay so.
 */
function commitDirs(worktree: string): string[] {
	try {
		const own = /^gitdir: (.+)$/m.exec(readFileSync(join(worktree, ".git"), "utf8"))?.[1];
		if (!own) return [];
		const common = resolve(own, readFileSync(join(own, "commondir"), "utf8").trim());
		return [own, ...["objects", "refs", "logs"].map((name) => join(common, name))];
	} catch {
		return [];
	}
}

/** The skills Antigravity would find by itself. It hides one by the name of its folder. */
function agySkills(cwd: string): string[] {
	const above: string[] = [];
	for (let dir = resolve(cwd); ; dir = dirname(dir)) {
		above.push(dir);
		if (dir === dirname(dir)) break;
	}
	const own = join(homedir(), ".gemini");
	const folders = [join(own, "antigravity-cli", "builtin", "skills"), join(own, "config", "skills"), join(homedir(), ".agents", "skills"), ...above.flatMap((dir) => [join(dir, ".agents", "skills"), join(dir, ".agent", "skills")])];
	const names = folders.flatMap((folder) => {
		try {
			return readdirSync(folder);
		} catch {
			return [];
		}
	});
	return [...new Set(names)].sort();
}

export interface GuestStart {
	harness: Guest;
	/** The child's own folder, removed when it is gone. */
	files: string;
	/** Its role prompt, already written into that folder. */
	promptFile: string;
	chat: { file: string; id: string; parent: string; from: number };
	cwd: string;
	model?: string;
	effort?: string;
	/** Whether the user trusts this project in pi: then the child does not ask again. */
	trusted: boolean;
	/** The only skills it may see. Left out, it has those the user has in that program. */
	skills?: Skill[];
	/** The child's worktree and the main checkout it belongs to, where codex looks for trust. */
	worktree?: { path: string; root: string };
	dispatch?: boolean;
}

/** Writes what the child needs into its folder, and returns the command for its tab. */
export function guestCommand(start: GuestStart): string[] {
	const { harness, files, promptFile, chat, model, effort, skills } = start;
	const skillsDir = join(files, "skills");
	if (skills) appendFileSync(promptFile, skillList(copySkills(skills, skillsDir)));
	const launcher = join(files, "pi-chat");
	const node = /^node(\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : "node";
	const env = { PI_CHAT_FILE: chat.file, PI_CHAT_ID: chat.id, PI_CHAT_PARENT: chat.parent, PI_CHAT_STATE: files, PI_CHAT_FROM: String(chat.from), PI_CHAT_HARNESS: harness, PI_CHAT_CWD: start.cwd, PI_CHAT_DISPATCH: start.dispatch ? "1" : "0" };
	// Its first run starts with it: until that run's stop, what arrives reaches it through the run's own hooks.
	writeFileSync(join(files, "busy"), "");
	writeFileSync(launcher, `#!/bin/sh\n${Object.entries(env).map(([key, value]) => `${key}=${quote(value)}`).join(" ")} exec ${quote(node)} ${quote(CHAT_CLI)} "$@"\n`);
	chmodSync(launcher, 0o700);
	const prompt = `Your task is the chat message from ${chat.parent} that comes with this prompt.`;
	// A child whose hooks do not run (codex, until the user trusts them) can still find its task.
	const orRead = `${prompt} If none came with it, run: ${launcher} read`;
	const command = (kind: string) => `${quote(launcher)} hook ${kind}`;
	// A watcher beside the program, for those that cannot wait in a hook. After the exec the program is its parent.
	const watched = (args: string[]) => ["sh", "-c", '"$0" hook watch-tab </dev/null >/dev/null 2>&1 & exec "$@"', launcher, ...args];

	if (harness === "claude") {
		const run = (kind: string, more: Record<string, unknown> = {}) => ({ type: "command", command: command(kind), ...more });
		const watch = run("watch", { asyncRewake: true, timeout: WATCH_SECONDS });
		const settings = join(files, "settings.json");
		writeFileSync(
			settings,
			JSON.stringify({
				// Rex cannot reliably distinguish a suggested reply from an unsent draft.
				promptSuggestionEnabled: false,
				...(skills ? { permissions: { deny: ["Skill"], allow: [`Read(/${skillsDir}/**)`] } } : {}),
				hooks: {
					// The watcher wakes it for a message that arrives while it is idle. One is started wherever a run
					// can be seen to go on, because a run that is interrupted ends without the stop that would start one.
					SessionStart: [{ hooks: [watch] }],
					UserPromptSubmit: [{ hooks: [run("prompt"), watch] }],
					PreToolUse: [{ matcher: "*", hooks: [watch] }],
					PostToolUse: [{ matcher: "*", hooks: [run("post-tool")] }],
					PostToolUseFailure: [{ matcher: "Bash", hooks: [run("failed-tool")] }],
					// When its run ends: report.
					Stop: [{ hooks: [run("stop"), watch] }],
					SessionEnd: [{ hooks: [run("end", { timeout: 10 })] }],
				},
			}),
		);
		// The prompt comes first: --allowedTools takes every word after it.
		return ["claude", prompt, "--settings", settings, "--append-system-prompt-file", promptFile, "--allowedTools", `Bash(${launcher} *)`, ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];
	}

	if (harness === "codex") {
		const hook = (event: string, kind: string, timeout = 30) => ["-c", `hooks.${event}=[{hooks=[{type="command",command=${toml(`${quote(node)} ${quote(CHAT_CLI)} hook ${kind}`)},timeout=${timeout}}]}]`];
		return watched([
			"env",
			...Object.entries(env).map(([key, value]) => `${key}=${value}`),
			"codex",
			...(model ? ["--model", model] : []),
			...(effort ? ["-c", `model_reasoning_effort=${toml(effort)}`] : []),
			"-c",
			`developer_instructions=${toml(readFileSync(promptFile, "utf8"))}`,
// Its update question would wait for an answer in a tab nobody looks at.
			"-c",
			"check_for_update_on_startup=false",
			...(skills ? ["-c", "skills.include_instructions=false"] : []),
			// As a table: -c takes a quoted path in the key itself for something else.
			...(start.trusted ? ["-c", `projects={${[start.cwd, ...(start.worktree ? [start.worktree.root] : [])].map((dir) => `${toml(dir)}={trust_level="trusted"}`).join(",")}}`] : []),
			...hook("SessionStart", "start"),
			...hook("UserPromptSubmit", "prompt"),
			...hook("PostToolUse", "post-tool"),
			...hook("Stop", "stop"),
			...hook("Interrupt", "interrupt", 3),
			// Its shell is sandboxed to the project: pi-chat writes to the chat and to its own folder.
			// Not --add-dir, with which codex refuses to start where its sandbox is read-only.
			"-c",
			`sandbox_workspace_write.writable_roots=[${[dirname(chat.file), files, ...(start.worktree ? commitDirs(start.worktree.path) : [])].map(toml).join(",")}]`,
			orRead,
		]);
	}

	const run = (kind: string) => [{ type: "command", command: command(kind) }];
	mkdirSync(join(files, ".agents"), { recursive: true });
	writeFileSync(join(files, ".agents", "hooks.json"), JSON.stringify({ "pi-chat": { SessionStart: run("start"), PreInvocation: run("invocation"), Stop: run("stop") } }));
	if (skills) writeFileSync(join(files, ".agents", "skills.json"), JSON.stringify({ exclude: agySkills(start.cwd) }));
	// --settings replaces a key for this session, so it starts from what the user has there.
	let own: { trustedWorkspaces?: string[]; permissions?: { allow?: string[] } } = {};
	try {
		own = JSON.parse(readFileSync(join(homedir(), ".gemini", "antigravity-cli", "settings.json"), "utf8"));
	} catch {
		// No settings of its own yet.
	}
	const settings = {
		trustedWorkspaces: [...(own.trustedWorkspaces ?? []), files, ...(start.trusted ? [start.cwd] : [])],
		permissions: { ...own.permissions, allow: [...(own.permissions?.allow ?? []), `command(${launcher})`] },
	};
	return watched(["agy", ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : []), "--add-dir", files, "--settings", JSON.stringify(settings), "--prompt-interactive", orRead]);
}

/** Only recognize a blank, single-line Claude editor at the bottom of the alternate screen.
 * The space after the chevron is Claude's nonbreaking space. Don't trim away typed spaces. */
export function claudePromptEmpty(screen: string): boolean {
	const lines = screen.split("\n");
	const footer = lines.pop() ?? "";
	if (!/^  (?:-- INSERT -- )?(?:\? for shortcuts|⏵⏵ [\w ]+ \(shift\+tab to cycle\))(?: · PR #\d+)?(?: · ← 1 agent)?$/.test(footer)) return false;
	// An optional model/cost status line, not an extra line of draft or a dialog.
	if (/^  \S+ • \S+ │ .+ │ .+$/.test(lines.at(-1) ?? "")) lines.pop();
	const rule = lines.pop() ?? "";
	return /^─{10,}$/.test(rule) && lines.pop() === "❯\u00a0" && lines.pop() === rule;
}

/**
 * Whether Antigravity's input line is empty, from the text of its screen: the last line between
 * two rules. A hint stands there in a new session, which is not a draft. Undefined when no input line is found.
 */
export function agyInput(screen: string): { empty: boolean; interrupted: boolean } | undefined {
	const lines = screen.trimEnd().split("\n");
	const rule = (line: string | undefined) => /^─{10,}\s*$/.test(line ?? "");
	const below = lines.findLastIndex((line) => rule(line));
	const above = lines.slice(0, Math.max(below, 0)).findLastIndex((line) => rule(line));
	if (above === -1 || !lines[above + 1]?.startsWith(">")) return undefined;
	const typed = lines.slice(above + 1, below).join("\n").slice(1).trim();
	const before = lines.slice(0, above).findLast((line) => line.trim()) ?? "";
	return { empty: !typed || /\(shift\+tab to cycle\)$/.test(typed), interrupted: /^\s*⎿\s+Interrupted\b/.test(before) };
}

/** The answer an Antigravity run ended with: the last thing the model said after the last prompt, from its transcript. */
export function agyAnswer(transcript: string): string {
	let answer = "";
	for (const line of transcript.split("\n")) {
		let step: { source?: string; type?: string; content?: unknown };
		try {
			step = JSON.parse(line);
		} catch {
			continue;
		}
		if (step?.type === "USER_INPUT") answer = "";
		else if (step?.source === "MODEL" && step.type === "PLANNER_RESPONSE" && typeof step.content === "string" && step.content.trim()) answer = step.content.trim();
	}
	return answer;
}
