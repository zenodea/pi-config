# Adaptive workflows for Pi

**Keep the finish line fixed. Let Pi change the next move.** Start with an opt-in brief that says what to prove, what not to touch and when to come back to you. Our [workers already choose how to solve a problem](../docs/guide.md#chat-projects-and-workers). The part worth experimenting with is how the lead decides whether another task is worth starting at all.

For an unfamiliar bug, let each finding change the investigation. For a migration across 200 packages, script the inventory and checks so nothing gets missed. The two fit together: give Pi the exceptions, not a script that tries to anticipate every exception.

## Agreed plan: one lead, changing plan

After an adversarial review with Claude Opus 5.5, we agreed on **a supervised trial, not a new workflow engine**. Nothing installed, no change to defaults, no automatic restart mechanism added. This is a proposal, not a result from real jobs.

**Why not copy Cursor’s hierarchy?** This setup already [gives workers whole problems](../extensions/subagent.ts#L647-L667). Its [wait command counts direct children](../extensions/subagent.ts#L738-L760), not their workers. A planner woken only by its own worker can finish without [forwarding its final reply](../extensions/lib/chat.ts#L959-L980) to the lead. That’s narrower than “nested reports get lost”: [closing a task notifies its creator](../extensions/lib/chat.ts#L446-L461). And [frontend](../agents/frontend.md#L22) and [backend](../agents/backend.md#L22) already coordinate directly on interfaces. Keep that useful exchange and give one lead responsibility for shared decisions.

### Prompt to try

Paste the brief below and your task in **one Pi message**. That’s the opt-in for this job. No `/adapt` command is installed. The numbers are trial guidance, [not enforced limits](../docs/guide.md#chat-projects-and-workers).

> State the goal, boundaries and proof in the conversation. Ask only about consequential ambiguity. Add checks, but don't relax success or expand scope without me. Inspect first. Write the next 1–3 moves before acting, not the whole plan. Reconsider after each useful result. Keep these moves in the todo panel unless it holds other unfinished work; then keep them in the conversation. When a finding adds, replaces, drops or revives a move, first write in the main conversation: Found … / Changed … / Next … . Then update the list. Never tick off a move that wasn’t done, and never clear unrelated todos. End with these changes in order, beside the final evidence. After two consecutive attempts on one question yield no new evidence, park it, continue independent work and report the gap.
>
> Start solo. Delegate only independent outcomes with checks, questions that could change a move, or necessary fresh reviews. Give each a lead-owned chat task and tell workers not to spawn. Aim for ≤3 active workers including reviews, ≤6 distinct delegated tasks per job excluding required reviews and same-task restarts. Queue at 3; at 6 finish safely yourself or report what remains, never skip required review.
>
> The lead owns shared decisions. Peers may compare findings; settle shared interfaces before dependent edits. You may code and integrate, but stay available while coordinating parallel writers. Before splitting writes across branches, clarify merge authority once if unknown. Use separate files and worktrees for concurrent writers. Replace obsolete work in a fresh, distinctly named worktree from verified current code; never merge the abandoned branch. Confirm the old run ended before reusing shared resources. Cancellation, “stopped” or an expired claim alone isn't proof.
>
> If I stop work, stay paused until I explicitly resume it. If woken while paused, acknowledge only; when unsure, ask before acting. Never infer success from silence. Done requires passing evidence on the final combined changes and a positive independent verdict on that version when review is required. Respect existing permissions. Otherwise report what remains unverified.

**Escape isn’t a team stop.** In an isolated test with a scripted model, a worker result started a new turn after the lead was interrupted. [Chat notifications request a turn](../extensions/chat.ts#L189-L220). Use [**`/agents` → Stop its current run**](../extensions/subagent.ts#L825-L870) for each active worker as well, and check that work has actually stopped. A prompt can’t guarantee a pause. Also, [reusing a worker name can reopen an old branch](../extensions/subagent.ts#L186-L208), which is why replacement work gets a new name.

### How to judge the trial

Pick up to three opt-in code changes within six weeks of the first trial. Each needs two plausible routes or parts, a finding that could change the plan, and testable success. Skip routine fixes, scripted batches and competing finished versions.

Record one line per job: `planned move → finding → changed move` **or** `defect missed by passing local checks → caught in final verification/review`; then worker starts, elapsed time, interruptions and the user’s yes/no on “worth it?”

Only propose an explicit [`/adapt` prompt template](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/prompt-templates.md) if at least two different jobs show a documented gain **and** get a user yes, with no false success, scope breach, missed required review or action while paused in any trial. Otherwise stay with ordinary Pi. This tests usefulness, not causation. Revisit nested planners only if two real jobs demonstrate lead overload across independent areas and tests cover nested reporting, waiting and [claim expiry](../extensions/lib/chat.ts#L317-L329).

### The terminal view: current move and last change

In a second adversarial review, Claude Opus 5.5 and I agreed to keep this inside Pi. **For the trial, use the existing interface.** The [todo panel](../extensions/todo.ts#L72-L124) shows the current move above the editor. Click it or press **Alt+T** to expand. Read changes of direction in the conversation; use [**`/chat`** and **`/agents`**](../docs/guide.md#chat-projects-and-workers) for live worker details. No extra screen opens and no new key takes focus.

**Why not a branching tree?** A finding can add a move without replacing one, or bring an old idea back for a different reason. The sequence of decisions matters more than the shape of the branches. A combined view could also be misleading: [todos follow the selected session branch](../extensions/todo.ts#L126-L141), while [switching with `/tree` keeps the project binding](../extensions/lib/chat-route.ts#L1-L18). A historical plan need not match what workers are doing now.

If the lead **recorded a reason but it was hard to find** on two jobs, show that same example as text and as an inline trail, and let the user choose. If the lead never wrote the reason, improve the instructions first. The user can also choose to build just the trail before job one and keep it the same throughout the trial. This choice is independent of the `/adapt` shortcut.

**Proposed expanded panel, not implemented:**

```text
▾ Todos (1/2)
├─ ✓ #1 Trace a reconnect
├─ ▶ #3 Check listener cleanup
└─ Changed: dropped #2 Check server retries
   Why: one delivery reached two listeners.
```

The smallest addition is an optional `why` on [todo create, update and delete](../extensions/todo.ts#L141-L190). After a successful change with a reason, append what actually changed and why, including the name of a removed move. Restoring it later gets another entry, not a rewrite of the first one. Only current items count; the fraction is **not** proof of correctness. Ordinary todos need no reason.

Show the last change in the expanded panel. Let [**`/todos`**](../extensions/todo.ts#L204-L222) wrap and scroll the full trail for that branch’s current list, even after completion, until cleared. Preserve old sessions, drafts and key behavior. Test narrow terminals, forks, `/tree`, and [questions that need keyboard focus](../extensions/ask.ts#L59-L75) while the list is open. Revisit a separate screen or tree only if a real job outgrows the panel and the user prefers it for reconstructing decisions.

## What Ultracode actually fixes in advance

[Claude Code’s `ultracode`](https://code.claude.com/docs/en/workflows#have-claude-write-a-workflow) requests a workflow for one prompt. With `/effort ultracode`, Claude decides when a request warrants one or several workflows across the session.

There are **two decisions**. Claude writes JavaScript for this particular job. Then [the runtime follows that script](https://code.claude.com/docs/en/workflows#when-to-use-a-workflow). The script can branch on findings, cross-check disputed results or [repeat a check until progress stops](https://code.claude.com/docs/en/workflows#example-workflow-prompts). It isn’t a fixed research → implement → review template. But *inside* the run, the script owns those choices and holds the intermediate results. For a human decision between stages, Anthropic recommends [separate runs](https://code.claude.com/docs/en/workflows#behavior-and-limits).

What you buy is repeatable coordination, not identical answers. [Resume replays agent starts](https://code.claude.com/docs/en/workflows#which-agents-run-again): change A, B, C to A, C, B and only A’s result is reused if the prompts differ at the second call. Interrupted agents start over. [Antigravity](https://antigravity.google/docs/dynamic-workflows/) and [Devin](https://docs.devin.ai/work-with-devin/dynamic-workflows) also have agents write scripts, in Python. Both distinguish scripted coordination from reusable instructions in skills ([Antigravity](https://antigravity.google/docs/migration/workflows-to-skills/), [Devin](https://docs.devin.ai/product-guides/skills)).

## Who gets the next decision?

| Pattern | How the work changes | What I’d borrow for Pi |
| --- | --- | --- |
| [Cursor’s swarm experiments](https://cursor.com/blog/self-driving-codebases) | Planning everything upfront left the system waiting for the slowest worker. Giving one agent every role led to premature completion. In the later design, a worker’s handoff prompts its planner to reconsider the next tasks. | Replan on a useful result, not after everybody finishes. Give shared decisions [one owner](https://cursor.com/blog/agent-swarm-model-economics). This is research, not a claim about every Cursor session. |
| [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams) | Peers can claim tasks, message each other and challenge competing explanations. You can redirect one peer directly. [Resuming the lead](https://code.claude.com/docs/en/agent-teams#limitations) leaves in-process teammates stopped. | Let two investigators compare conflicting evidence directly. A saved task list isn’t a running team. |
| [Codex long-running work](https://learn.chatgpt.com/docs/long-running-work) | On supported desktop models, Persistent mode can absorb a correction and return to unfinished work in the same turn. `/goal` and `/persistent` activate that mode. In fallback Goal mode you can pause, edit, resume or clear a separate goal. | Keep the objective and checks visible when the user changes direction. Continuing a task and [delegating it](https://learn.chatgpt.com/docs/agent-configuration/subagents) are separate choices. |
| [Factory Missions](https://factory.com/news/missions-architecture) | Before implementation the lead wrote behavioral assertions. Fresh validators tested them but didn’t fix bugs. The lead turned actionable failures into tasks and retried validation, or returned a blocker to the user. | Define success before choosing an implementation. On risky changes, separate the person or agent judging the result from the one who wrote it. |
| [Factory Workstreams](https://docs.factory.com/workstreams/overview), replacing Missions | With [PR auto-fix](https://docs.factory.com/workstreams/pull-requests#auto-fix) enabled, a failed required check, new review or merge conflict starts a turn for the owning agent. Updates pause at a per-PR limit. | Send a narrow failure back to its owner. Involve the lead when a finding changes scope or invalidates another worker’s assumptions. |
| [Copilot planning in VS Code](https://code.visualstudio.com/docs/agents/run/planning) | You can comment on a plan and send it back **without** approving implementation. You can also edit or save it. [Copilot cloud sessions](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/manage-and-track-agents) accept steering after the current tool call without restarting. | Ask for a decision when it belongs to the user. Don’t treat feedback on a proposal as permission to act. |

## Example: a finding changes the plan

> Fix the duplicate notification after reconnect. Prove one retried event is displayed once and two distinct events with identical text are both displayed. Preserve the wire format.

First moves: trace one event end to end, then investigate server retries if it was delivered twice.

Suppose the first trace shows **one delivery, two callbacks**. Check listener cleanup and skip the server investigation. If it shows **two deliveries**, that fix no longer follows. Ask a helper whether retries keep the same event ID while you trace the client’s replay handling. If IDs are stable, test deduplication by ID. If no stable identity exists, show the two indistinguishable cases and ask about the protocol. Suppressing repeated text would make the first check green by breaking the second. These are hypothetical branches, not findings about this repo.

The reusable part is the decision rule: **before starting another task, name the question it would answer and what you’d do differently depending on the answer.** Don’t save that particular sequence of debugging steps as the workflow.

Example entry: “Found one delivery with two callbacks / Changed: dropped the retry investigation / Next: check which listeners survived reconnect.”

## What this setup already does, and where it can mislead us

**Create work as evidence arrives.** [New tasks can depend on existing IDs](../extensions/lib/chat-act.ts#L354-L416). [Worker results and addressed replies already wake the parent](../extensions/chat.ts#L189-L220). While waiting for a worker, don’t spend model calls asking whether it has finished. Leave the latest evidence, remaining question and next check in the task thread. After [rejoining a project](../docs/guide.md#chat-projects-and-workers), check ownership and the current checkout first. Joining neither claims tasks nor revives closed tabs.

**A ready task doesn’t mean the current code passed review.** In a throwaway chat at `92c8e2e`, I used [`act`](../extensions/lib/chat-act.ts) and [`readChat`](../extensions/lib/chat.ts#L762-L768) to run `fix → review → integrate`. After fix and review succeeded, I [reopened](../extensions/lib/chat-act.ts#L445-L466) the fix, claimed it again and failed it.

| State read from the chat | Fix | Review (needs fix) | Integrate (needs review) |
| --- | --- | --- | --- |
| Original work | completed | completed | ready |
| Fix reopened | ready | completed | ready |
| Fix failed | failed | completed | ready |

A new verification task depending directly on the fix waited. [Readiness checks direct prerequisites](../extensions/lib/chat.ts#L416-L426), not whether the reviewed code is still current. Retire obsolete work and require fresh verification after relevant changes, including uncommitted edits.

**A successful review can mean “do not merge.”** We [explicitly tell workers](../extensions/subagent.ts#L262-L268) that finding a bug is a successful review. Read the [reviewer’s verdict](../agents/reviewer.md), not just the task status. [Observed check exits](../extensions/lib/worker-evidence.ts#L1-L52) don’t establish which arguments ran against which final change. And [a task’s author can unblock it](../extensions/lib/chat-act.ts#L445-L466), so that state change isn’t evidence of human approval either.

## Alternatives considered, not part of the trial

- **Reusable instructions:** a [Pi skill](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/skills.md#understand-how-skills-load) can bundle supporting material, but the trial only needs a prompt. Keep [/best-of](../extensions/best-of.ts#L49-L81) for competing finished attempts. It sends instructions, not a scheduler.
- **The lead stops too soon:** [pi-goal](https://github.com/Michaelliv/pi-goal/blob/3f100be5434454d3388755a119d01caca9127c16/README.md#completion-behavior) lets the same agent declare completion. [pi-verified-goal](https://github.com/jkeskikangas/pi-verified-goal/blob/3c71176951e3e432f046160c8c4754fde4fa73e2/src/index.ts#L200-L267) optionally runs a command first, then by default asks an independent auditor. Rejection sends findings back; repeated rejection blocks for a person. Its [wait signal](https://github.com/jkeskikangas/pi-verified-goal/blob/3c71176951e3e432f046160c8c4754fde4fa73e2/src/index.ts#L64-L70) is `actors:waiting`, not [our chat events](../extensions/lib/chat.ts#L948-L950). Don’t assume it knows when Rex workers are busy.
- **We want a smaller intervention:** on a known failing check with no pending worker, try one reminder modeled on [go-on.ts](../extensions/go-on.ts#L18-L33). Pi 1.10’s [`agent_before_settle`](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md#agent_start--agent_end--agent_settled) can request one more response; an unconditional continuation [can loop indefinitely](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md#turn_start--turn_end). Don’t continue past a user stop, a pending decision or exhausted attempts.
- **We actually need replayable batches:** the separate [pi-ultracode 0.11.2](https://github.com/ekil1100/pi-ultracode/blob/v0.11.2/README.md#core-features) already combines scripted runs with [adaptive investigation depth](https://github.com/ekil1100/pi-ultracode/blob/v0.11.2/src/depth.ts#L12-L30). Its [workers don’t load ambient Pi extensions, and resume requires matching run inputs](https://github.com/ekil1100/pi-ultracode/blob/v0.11.2/README.md#guardrails). Borrow the idea of escalating only when evidence warrants it; don’t assume those workers inherit this repo’s chat or guards.
