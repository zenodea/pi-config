/**
 * Best of - several agents try the same task, and I keep the one I like.
 *
 *   /best-of make the settings page easier to scan      three attempts
 *   /best-of 5 make the settings page easier to scan    two to eight
 *   /best-of 3 fix the flaky test, one each on pi, claude and codex
 *
 * Each attempt is a subagent (subagent.ts) in a git worktree and branch of its
 * own. The command writes the procedure; the agent here starts the attempts,
 * compares what comes back and asks me which to merge. The other branches stay.
 */

import { randomBytes } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const MESSAGE = "best-of";
const USUAL = 3;
const FEWEST = 2;
const MOST = 8;

interface Details {
	count: number;
	task: string;
}

/** "5 do this" is five attempts at "do this"; without a number in front it is the usual three. */
function parse(args: string): Details {
	const [, count, task] = /^(?:(\d+)(?:\s+|$))?([\s\S]*)$/.exec(args.trim())!;
	return { count: count === undefined ? USUAL : Number(count), task: task!.trim() };
}

const procedure = ({ count, task }: Details, names: string[]) => `The user typed /best-of: they want ${count} separate attempts at one task, to choose the best from.

Task: ${task}

1. Write one spec for it, complete on its own: what this conversation already settled, the target, the limits, and the check that proves it is done. Ask the user first only if you cannot tell what they want.
2. Start ${count} subagents one after another, without doing the task yourself: ${names.join(", ")}. Use exactly these names, since a name used before would continue an old branch. Give each worktree "new", the same profile, the same tier and the same spec, word for word. Use the same program and model for all, unless the user named several to try. If the task leaves the approach open, as a design does, use instructions to give each a different direction to take. Tell each to commit its work, to run servers on a port of its own, and not to read or discuss the other attempts.
3. Wait until all have reported. If one fails, carry on with the rest and say so.
4. Compare them yourself; their reports are claims. Run the same check on each in its worktree and read each diff against where it branched off. For anything with a screen, take the same screenshots of each and put them side by side on one artifact canvas, labelled by name. Judge by the task: does it work, is it simple, does it fit the project. Do not favour the longest.
5. Show the user a short comparison: what each did differently, what is wrong with it, and how to try it. Name the one you would pick and why. End your turn by asking in plain text which to keep (or none), so they can try them first. Merge nothing before they answer.
6. Merge only the one they chose, check the result, then close all ${count}. The branches that were not chosen stay; say what they are called. If they like a part of another attempt, add it after the merge.`;

export default function (pi: ExtensionAPI) {
	pi.registerMessageRenderer<Details>(MESSAGE, (message, { expanded }, theme) => {
		const head = `${theme.fg("accent", "◈")} ${theme.bold(`best of ${message.details?.count ?? ""}`)} ${message.details?.task ?? ""}`;
		return new Text(expanded && typeof message.content === "string" ? `${head}\n${theme.fg("muted", message.content)}` : head, 1, 0);
	});

	pi.registerCommand("best-of", {
		description: `Several agents try the same task, each in its own worktree, and you pick one. /best-of [${FEWEST}-${MOST}] <task>`,
		handler: async (args, ctx) => {
			const asked = parse(args);
			if (!asked.task) return ctx.ui.notify(`/best-of [${FEWEST}-${MOST}] <task>, for example: /best-of 3 make the settings page easier to scan`, "info");
			if (asked.count < FEWEST || asked.count > MOST) return ctx.ui.notify(`/best-of takes ${FEWEST} to ${MOST} attempts.`, "warning");
			if (!process.env.REX_BLOCK) return ctx.ui.notify("/best-of opens each attempt in a Rex tab, and this pi is not running inside Rex.", "warning");
			// A worktree needs a commit to start from.
			const head = await pi.exec("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: ctx.cwd });
			if (head.code !== 0) return ctx.ui.notify("/best-of gives each attempt a git worktree, so it needs a git repository with at least one commit.", "warning");
			const run = randomBytes(2).toString("hex");
			const names = Array.from({ length: asked.count }, (_, i) => `try-${run}-${i + 1}`);
			pi.sendMessage({ customType: MESSAGE, content: procedure(asked, names), display: true, details: asked }, { deliverAs: "followUp", triggerTurn: true });
		},
	});
}
