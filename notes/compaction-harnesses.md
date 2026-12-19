# Rolling handoffs for long coding sessions

19 December 2026 · Pi 1.10.0 · [Local measurements](astra-compaction.md) · [Background strategies](compaction-strategies.md)

**Try a soft 2–4k token target for the whole handoff, not a generation cap.** This is a local experiment, not an industry default. In the [Astra sample](astra-compaction.md#where-the-time-went), median output rose from 2,788 tokens on the first compaction to 14,958 on the third or later. The trigger, recent history budget and summary length are three different controls.

## What the harnesses actually preserve

- **Pi 1.10.0** keeps about 20k recent tokens. The 16,384-token reserve sets the [automatic trigger, not the output cap][pi-budget]. It [updates one structured summary][pi-prompt], asking to preserve all prior information and completed items while permitting removal of irrelevant details. `/compact [instructions]` adds focus rather than replacing the instructions. A [split turn][pi-split] can mean two sequential outputs: history and the start of the ongoing request. With no new history, Pi reuses the old summary unchanged. It then appends read/modified paths and stores them in `details`. [Length stops and errors][pi-failure] fail rather than saving a partial checkpoint.
- **OpenCode, text mode** is the closest prompt to borrow. It [consolidates the prior checkpoint][oc-prompt], rewrites verbose legacy summaries once, gives newer evidence precedence, removes resolved questions and asks for at most 15 important paths with reasons. It preserves exact commands, errors and commit state. [Automatic and manual compaction][oc-doc] normally retain about 15k recent tokens separately. A [hook can supply the result][oc-hook]. The [output limit follows available room][oc-fit], not a short prose target. A response without **any** expected heading gets [one retry, then failure][oc-retry]. [Stale background drafts][oc-bg] fall back to normal compaction.
- **Codex CLI** supports an [automatic trigger][cx-trigger] and [manual compaction][cx-route]. Its local path uses [one concise handoff prompt][cx-prompt] for progress, constraints, decisions, next steps and critical references, not an accumulating file inventory. [`compact_prompt` can replace it][cx-custom]. It [replaces the old summary][cx-history] and [budgets 20k tokens][cx-limit] for retained user messages, not summary prose. On local input overflow it [removes oldest input and retries][cx-overflow]. Remote V2 instead [requires a completed stream and exactly one compaction item][cx-remote]. The local prompt is not evidence of the server's instructions or target.
- **Claude Code** [automatically summarizes requests and key snippets][cc-how]. A project `CLAUDE.md` “Compact Instructions” section or `/compact <focus>` guides preservation. Root rules and plan state [reload separately][cc-reload]; since v2.1.345 it restores up to five recently modified paths, not file bodies. Early conversational constraints can be lost. Repeated immediate refills [stop with an error][cc-fail]. These docs do not specify an update algorithm, a summary token cap or a general failed-generation fallback.

## Smallest change here

1. Pass focus as argument five of the [existing speculative `compact()` call](../extensions/background-compaction.ts#L91-L105). Pi appends it to [history][pi-focus] and [turn prefix][pi-prefix]. Ask for roughly 3k total, shorter when simple, longer when necessary. For a split, suggest ~2k history and ~1k turn context. These are independent requests, not an enforced combined budget.

   > Rewrite one current state, not a chronology. Keep the active goal, exact user constraints and unanswered requests, decisions and reasons, blockers, next action and critical paths or symbols. Say what changed, what was verified and what failed or remains untested. Prefer newer evidence. Collapse completed work into outcomes; omit superseded detail and recoverable logs. Never sacrifice a required fact to hit the target.

2. Keep the [existing adoption checks](../extensions/background-compaction.ts#L135-L181): threshold only, original boundary and intact tail, current branch/model/settings and room to continue. Reject blank, incomplete or stale drafts; let native Pi handle fallback, overflow and manual focus. Never slice prose or force a 4k stop. If repeated splits still accumulate old summaries, evaluate **one** rewrite over the previous checkpoint and ordered covered messages, only when the input fits.
3. Measure saved size separately from generated prose. [Pi appends paths after generation][pi-split]; a shorter prompt cannot bound that list. If necessary, show only relevant paths plus an omitted count, leaving full metadata on the checkpoint. [Native Pi skips prior hook metadata][pi-files]; [our draft preparation](../extensions/background-compaction.ts#L31-L40) carries `background` details forward, but native fallback need not. Keep indispensable paths in the handoff itself.

Judge successive handoffs by whether the next agent can identify the constraints, locate the change, distinguish verified from pending work and take the right next action. Compare latency and size only alongside that check.

[pi-budget]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/docs/compaction.md#L30-L48
[pi-prompt]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/compaction/compaction.ts#L508-L581
[pi-split]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/compaction/compaction.ts#L978-L1058
[pi-failure]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/compaction/compaction.ts#L583-L599
[pi-focus]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/compaction/compaction.ts#L715-L751
[pi-prefix]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/compaction/compaction.ts#L1077-L1103
[pi-files]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/docs/compaction.md#L198-L204
[oc-prompt]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/session/compaction.ts#L205-L278
[oc-doc]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/services/site/src/docs/content/compaction.mdx#L11-L91
[oc-hook]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/session/compaction.ts#L1039-L1058
[oc-fit]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/session/compaction.ts#L1410-L1430
[oc-retry]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/session/compaction.ts#L640-L682
[oc-bg]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/services/site/src/docs/content/compaction.mdx#L146-L166
[cx-trigger]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/config.schema.json#L9628-L9632
[cx-route]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/tasks/compact.rs#L50-L85
[cx-prompt]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/prompts/templates/compact/prompt.md
[cx-custom]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/compact.rs#L274-L291
[cx-history]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/compact.rs#L755-L870
[cx-limit]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/compact.rs#L73
[cx-overflow]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/compact.rs#L382-L398
[cx-remote]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/compact_remote_v2.rs#L562-L580
[cc-how]: https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up
[cc-reload]: https://code.claude.com/docs/en/context-window#what-survives-compaction
[cc-fail]: https://code.claude.com/docs/en/troubleshooting#auto-compaction-stops-with-a-thrashing-error
