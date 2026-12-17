# How coding agents handle compaction

17 December 2026 · Research for Pi 1.10 and Astra 6.3. [Local baseline and measurement method](astra-compaction.md).

**Separate how often we compact from how long we wait.** Send smaller results in the first place to slow context growth. Write a short, replaceable handoff to limit generation. If pauses are still disruptive, prepare that handoff while the agent works, but don't install it early. That's different from lowering the compaction threshold.

## Who does what

| System | What it actually does | What matters for Pi |
| --- | --- | --- |
| [OpenCode 2.6.1][oc] | Normally starts a background summary up to 60k tokens before the threshold. Keeps it in memory; at the threshold, installs it plus everything since. Waits if unfinished; falls back if the earlier history changed or too much new context accumulated. | Closest model for hiding pauses. Its [prompt][oc-prompt] asks for one current handoff and at most 15 relevant files. Unused drafts still cost tokens. Native compaction is a separate path. |
| [Claude Code][claude] | Precomputes in the background for eligible plans and sessions. [Idle compaction][idle] is a separate behavior. It [reloads durable rules and plan state][reload] and can restore file paths rather than file bodies. | Keep facts that already live in the project or task board out of recurring prose. Background summaries count toward usage. |
| [Oh My Pi][omp] | For eligible strategies, [starts one job][omp-job] about 12.5% of the trigger early, clamped to 8,192–32,000 tokens. [Checks the snapshot and remaining space][omp-check] before using it. Its [experimental notebook][omp-notes] instead keeps one replaceable 16 KiB note plus recent interactions and searchable history. | A useful design, not a free win. A [closed, unmerged OMP experiment][omp-cost] reported very little cache reuse and slower foreground responses during overlap on two other providers. The notebook depends on the agent keeping it current. |
| [Codex][codex] | Supports provider-side compaction and a [short local handoff prompt][codex-prompt]. The [background implementation][codex-bg] validates a prepared prefix and can fall back, but its [feature flag][codex-flag] is under development and **off by default** at the checked commit. | Don't assume every Codex session precomputes. Provider checkpoints and plain Markdown are different mechanisms. |
| [Gemini CLI 0.74.0][gem] | Normally drafts a summary, then makes a second serial request to check or improve it. Separately [limits older tool output][gem-tools]. [Background snapshots][gem-bg] are experimental. | A second request is a quality trade-off, not a latency optimization. |
| [Cursor][cursor] | Stores long results outside the prompt and gives the agent a way to retrieve missing details, including older history after summarization. | Our [shell wrapper](../extensions/bash-output.ts) already does something similar for large outputs. For `read`, prefer targeted ranges; if content is shortened, keep it retrievable under normal permissions. |
| [Factory][factory] | Merges new material into a structured record of intent, changed files, decisions and next actions. Tests recall, file tracking, decisions and continuation. | Adopt the evaluation questions. A small summary is a failure if the agent repeats work or forgets a constraint. |

## What changes the recommendation for Astra

[JetBrains Research][jetbrains] found that hiding old tool outputs matched or slightly exceeded summarization's solve rate in their SWE-bench experiments. But [OpenAI explicitly warns][prefix] that editing previously submitted output can invalidate cache reuse and cause subsequent reasoning items to be dropped. It recommends shortening **before first delivery**. That's a better fit for this setup than continually trimming old `read` and `bash` results.

I checked saved Pi `openai_input_transformations` diagnostics in the [same sample](astra-compaction.md). The first successful response after **46/46** observable 6.3 compactions and **37/37** on 6.2 reported at least one new `prefix_mismatch` removal relative to the preceding response. The 47th 6.3 compaction had no follow-up before the cutoff. Pi [puts a text summary before retained messages][pi], changing the earlier history. A removal is **not** evidence of an incorrect answer, and it happens *after* the measured pause. This is a cost of changing history, not an explanation for why 6.3 writes longer summaries.

[OpenAI native compaction][native] preserves the ability to reuse subsequent reasoning. Its encrypted checkpoint must be replayed correctly, not pasted into a text summary. The [pi-codex-compact extension][plugin] implements this, but backend access and recovery after switching providers are not guaranteed. Its [small published comparison][case] took 42.5 s remotely versus 36.7 s for Pi text on a different model and workload. That's not evidence of an Astra speedup. Test compatibility, recall and portability separately; don't enable a new provider route by default.

## Is there time to prepare a summary?

I replayed **timing metadata only** from the 46 timed 6.3 compactions. For each candidate start, I counted the duration of successful assistant responses *after* the first response crossing that mark and before compaction. I excluded user idle time, tool runtime and the crossing response itself. I compared that time with the actual pause for that same compaction. The real trigger stayed at 255,616.

| Start drafting at | Median work available | Enough time to cover the observed pause | Other intervals reaching the mark but not compacting by cutoff |
| ---: | ---: | ---: | ---: |
| 195,616 (60k early) | 609 s | 45/46 | 10 |
| 210,000 | 461 s | 45/46 | 7 |
| 223,664 (12.5% early) | 320 s | 40/46 | 4 |
| **230,000** | **259 s** | **39/46** | **2** |
| 240,000 | 152 s | 27/46 | 2 |

**Not a speed benchmark.** Starting earlier changes the summary input, competes for provider capacity, and may leave more unsummarized material after the swap. Some drafts go unused; some intervals were simply unfinished. At 230k the median additional context before the last response was about 24k tokens. If this is retained on top of the usual recent tail, the next compaction may come sooner. Measure that too.

## Smallest experiments worth running

1. **Shorten the handoff first.** Pi [updates one summary][pi-prompt], not a stack, but asks to preserve all prior information. Test one fresh handoff targeting 2–3k tokens: active goal, constraints, decisions, unresolved work, critical evidence and next action. Keep the recent exchange verbatim and retain references to the board rather than copying completed tasks. Reject incomplete output; preserve normal fallback. The target is a hypothesis, not a proven optimum.
2. **Bound the file list separately.** Pi [appends paths after generation][pi-files]; [others have seen these dominate][pi-issue]. In these 47 Astra 6.3 entries, file-list blocks were a median **19.5% of saved summary characters** and the largest entry listed **406 paths**. Keep full metadata locally; show recent relevant files and an omitted count. This saves future input, not the time already spent generating prose.
3. **If still slow, test one in-memory draft at ~230k.** Keep working and only swap at Pi's existing threshold. Verify session, branch, model and unchanged covered history; preserve new messages and complete tool pairs. Reject stale or ineffective drafts; never start a second pass just because the first was late. [pi-precompact][pre] is a design reference, but its [version gate][gate] excludes Pi 1.10 by default. [pi-async-compaction][early] can install earlier, a different trade-off.
4. **Compare total task cost and continuity**, not just the pause. Record visible wait, abandoned jobs, concurrent response latency, cache hits, time to next compaction and whether constraints, files, verification results and remaining work survived. Prefer synthetic test sessions. No paid tests, new software or setting changes were used in this research.

[oc]: https://github.com/anomalyco/opencode/blob/a16cfc2336b4e7a1f9ce2f0f9b218eb35c22a222/services/site/src/docs/content/compaction.mdx#L146-L166
[oc-prompt]: https://github.com/anomalyco/opencode/blob/a16cfc2336b4e7a1f9ce2f0f9b218eb35c22a222/packages/core/src/session/compaction.ts#L205-L278
[claude]: https://code.claude.com/docs/en/settings-reference#precomputecompactionenabled
[idle]: https://code.claude.com/docs/en/settings-reference#idlecompaction
[reload]: https://code.claude.com/docs/en/context-window#what-survives-compaction
[omp]: https://github.com/can1357/oh-my-pi/blob/745aa29ba5db65fc6d744c539f344581a7f47d78/packages/coding-agent/src/session/speculation-lead.ts#L13-L24
[omp-job]: https://github.com/can1357/oh-my-pi/blob/745aa29ba5db65fc6d744c539f344581a7f47d78/packages/coding-agent/src/session/session-maintenance.ts#L2911-L2950
[omp-check]: https://github.com/can1357/oh-my-pi/blob/745aa29ba5db65fc6d744c539f344581a7f47d78/packages/coding-agent/src/session/session-maintenance.ts#L3237-L3354
[omp-notes]: https://github.com/can1357/oh-my-pi/blob/745aa29ba5db65fc6d744c539f344581a7f47d78/docs/compaction.md#L168-L219
[omp-cost]: https://github.com/can1357/oh-my-pi/pull/22215
[codex]: https://github.com/openai/codex/blob/cca07d70f67e9b780f89a2d6fb81f755ba18b04c/codex-rs/core/src/tasks/compact.rs#L63-L90
[codex-prompt]: https://github.com/openai/codex/blob/cca07d70f67e9b780f89a2d6fb81f755ba18b04c/codex-rs/prompts/templates/compact/prompt.md
[codex-bg]: https://github.com/openai/codex/blob/cca07d70f67e9b780f89a2d6fb81f755ba18b04c/codex-rs/core/src/compact_remote_v2_installation.rs#L1-L95
[codex-flag]: https://github.com/openai/codex/blob/cca07d70f67e9b780f89a2d6fb81f755ba18b04c/codex-rs/features/src/lib.rs#L3033-L3039
[gem]: https://github.com/google-gemini/gemini-cli/blob/1f9ca729b84e7ef536bb964110d99253fb11cd7e/packages/core/src/context/chatCompressionService.ts#L730-L799
[gem-tools]: https://github.com/google-gemini/gemini-cli/blob/1f9ca729b84e7ef536bb964110d99253fb11cd7e/packages/core/src/context/toolOutputMaskingService.ts#L24-L153
[gem-bg]: https://github.com/google-gemini/gemini-cli/blob/1f9ca729b84e7ef536bb964110d99253fb11cd7e/packages/core/src/context/config/profiles.ts#L70-L169
[cursor]: https://cursor.com/blog/dynamic-context-discovery
[factory]: https://factory.com/news/evaluating-compression
[jetbrains]: https://arxiv.org/abs/2508.21433
[prefix]: https://developers.openai.com/api/docs/guides/keep-prefix-unchanged
[native]: https://developers.openai.com/api/docs/guides/compaction
[plugin]: https://github.com/narumiruna/pi-extensions/blob/fa684d64a5295bb17fcf2f84bf1e0ecfdf0a97cb/packages/pi-codex-compact/README.md#L65-L129
[case]: https://github.com/narumiruna/pi-extensions/blob/fa684d64a5295bb17fcf2f84bf1e0ecfdf0a97cb/packages/pi-codex-compact/benchmark/case-studies/frontier-2026-10-18/README.md#L103-L137
[pi]: https://github.com/earendil-works/pi/blob/752fc224d4ac99d38789422a359377b9f6aa8f8f/packages/coding-agent/docs/compaction.md#L43-L83
[pi-prompt]: https://github.com/earendil-works/pi/blob/752fc224d4ac99d38789422a359377b9f6aa8f8f/packages/coding-agent/src/core/compaction/compaction.ts#L542-L575
[pi-files]: https://github.com/earendil-works/pi/blob/752fc224d4ac99d38789422a359377b9f6aa8f8f/packages/coding-agent/src/core/compaction/compaction.ts#L978-L1047
[pi-issue]: https://github.com/earendil-works/pi/issues/11297
[pre]: https://github.com/patlux/pi-precompact/blob/e526111a27eaafebfe5daf60a6204aee61f5bee7/src/controller.ts#L318-L455
[gate]: https://github.com/patlux/pi-precompact/blob/e526111a27eaafebfe5daf60a6204aee61f5bee7/src/native.ts#L41-L91
[early]: https://github.com/almogdepaz/pi-async-compaction/blob/a02c004b71654165810b4c4672ab1da0f2a13f96/src/core.ts#L123-L188
