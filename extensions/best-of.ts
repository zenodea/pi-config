/**
 * Best of - several agents try the same task, and I keep the one I like.
 *
 *   /best-of make the settings page easier to scan      three attempts
 *   /best-of 5 make the settings page easier to scan    five attempts
 *   /best-of 3 fix the flaky test, one each on pi, claude and codex
 *
 * Each attempt is a subagent (subagent.ts) in a git worktree and branch of its
 * own. The command writes the procedure; the agent here starts the attempts,
 * compares what comes back and asks me which to merge. The other branches stay.
 */

import { randomInt } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const MESSAGE = "best-of";
const USUAL = 3;
/** What attempts are called, after "try-": easier to tell apart and remember than numbers. */
const WORDS = ["amber", "birch", "cedar", "coral", "daisy", "ember", "fern", "flint", "hazel", "iris", "ivory", "jade", "lemon", "lilac", "lotus", "maple", "mint", "moss", "olive", "onyx", "opal", "pearl", "pine", "plum", "poppy", "quartz", "river", "ruby", "sage", "slate", "tulip", "willow"];

/** Names no branch has yet: a subagent with the name of an old branch would go on from it. */
function pickNames(count: number, branches: string[]): string {
	const used = new Set(branches.map((branch) => branch.split("/").at(-1)!));
	// A range keeps large requests out of both the allocation and the model's context.
	if (count > WORDS.length) {
		const word = WORDS[randomInt(WORDS.length)];
		let prefix = `try-${word}-`;
		for (let round = 2; [...used].some((name) => name.startsWith(prefix)); round++) prefix = `try-${word}${round}-`;
		return `${prefix}1 through ${prefix}${count}`;
	}
	const free = (end: string) => WORDS.map((word) => `try-${word}${end}`).filter((name) => !used.has(name));
	let names = free("");
	for (let round = 2; names.length < count; round++) names = [...names, ...free(String(round))];
	return Array.from({ length: count }, () => names.splice(randomInt(names.length), 1)[0]!).join(", ");
}

interface Details {
	count: number;
	task: string;
}

/** "5 do this" is five attempts at "do this"; without a number in front it is the usual three. */
function parse(args: string): Details {
	const [, count, task] = /^(?:(\d+)(?:\s+|$))?([\s\S]*)$/.exec(args.trim())!;
	return { count: count === undefined ? USUAL : Number(count), task: task!.trim() };
}

const procedure = ({ count, task }: Details, names: string) => `The user typed /best-of: they want ${count} separate attempts at one task, to choose the best from.

Task: ${task}

1. Write one self-contained brief: the goal, the user's constraints and the same acceptance check for everyone. For a screen, specify the state and viewport to capture. Ask only if the goal is unclear.
2. Start ${count} subagents one after another, without doing the task yourself: ${names}. Use exactly these names, since a name used before would continue an old branch. Give each worktree "new", the same profile, the same tier and the same spec, word for word. Use the same program and model for all, unless the user named several to try. If the task leaves the approach open, as a design does, use instructions to give each a different direction to take. Tell each to work independently, use its own port, and not read or discuss other attempts.
3. Have each worker finish, test and fix its attempt, commit it and report briefly on separate lines: Result: approach and commit, Checks: agreed check and actual result, Open: tradeoffs, gaps or failures, Preview: how to try it and screenshot path if visual. Wait for all reports. Keep failed attempts visible and carry on with the rest.
4. Compare the evidence against the brief. The automatic Observed line shows commit movement and recognized check exits when available, not proof the right check ran on that commit. Follow up on missing, conflicting or risky results instead of redoing every check. Never count an unrun check as passed. For screens, put the matching screenshots side by side on one artifact canvas, labelled by name. If screenshots or the canvas are unavailable, give the available preview paths and describe exactly what could not be compared.
5. Show a short comparison of approaches, checks, tradeoffs and how to try each. Recommend one for fit, simplicity and correctness, not length. Ask in plain text which to keep (or none). Merge nothing before they answer.
6. Merge only the one they chose and verify the integrated result before closing the attempts. The other branches stay; say what they are called. If they like a part of another attempt, add it after the merge and check again.`;

export default function (pi: ExtensionAPI) {
	pi.registerMessageRenderer<Details>(MESSAGE, (message, { expanded }, theme) => {
		const head = `${theme.fg("accent", "◈")} ${theme.bold(`best of ${message.details?.count ?? ""}`)} ${message.details?.task ?? ""}`;
		return new Text(expanded && typeof message.content === "string" ? `${head}\n${theme.fg("muted", message.content)}` : head, 1, 0);
	});

	pi.registerCommand("best-of", {
		description: "Several agents try the same task, each in its own worktree, and you pick one. /best-of [count] <task>",
		handler: async (args, ctx) => {
			const asked = parse(args);
			if (!asked.task) return ctx.ui.notify("/best-of [count] <task>, for example: /best-of 3 make the settings page easier to scan", "info");
			if (!Number.isSafeInteger(asked.count) || asked.count < 2) return ctx.ui.notify("Give a whole number of attempts, at least two.", "warning");
			// A worktree needs a commit to start from.
			const head = await pi.exec("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: ctx.cwd });
			if (head.code !== 0) return ctx.ui.notify("/best-of gives each attempt a git worktree, so it needs a git repository with at least one commit.", "warning");
			const branches = await pi.exec("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads/"], { cwd: ctx.cwd });
			if (branches.code !== 0) return ctx.ui.notify("Could not list local branches. No attempts started; check git and try again.", "warning");
			const names = pickNames(asked.count, branches.stdout.split("\n"));
			pi.sendMessage({ customType: MESSAGE, content: procedure(asked, names), display: true, details: asked }, { deliverAs: "followUp", triggerTurn: true });
		},
	});
}
