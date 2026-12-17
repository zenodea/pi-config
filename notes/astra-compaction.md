# Astra compaction in Pi · 17 Dec 2026

Astra 6.3 reached the **same threshold** in fewer assistant responses. The longer pauses tracked the growing amount of text Pi asked the model to regenerate, especially after the first compaction. This is a comparison of local workloads, not a controlled model benchmark.

## What happened

| Main sessions | Astra 6.2 | Astra 6.3 |
| --- | ---: | ---: |
| Observed dates (UTC) | Nov 18–Dec 15 | Dec 12–17 |
| Sessions using the model | 92 | 60 |
| Successful assistant responses, including tool calls | 9,984 | 7,995 |
| Saved compactions | 37 | 47 |
| Compactions per 1,000 successful responses | 3.71 | 5.88 |
| Median context just before compaction | 256,418 | 256,719 |
| Median responses to first compaction after tools | 132 | 94 |
| Median tool results to that point | 215 | 221 |

The raw rate increased 59%. Session length and task mix matter: the first compaction came after almost the same number of tool results, but 6.3 called more tools per response. Across consecutive successful responses within the same model and compaction interval, context grew by **2,083 vs 1,709 tokens** on average (+22%, measured by changes in `usage.totalTokens`, not by adding billed inputs). Assistant outputs averaged about 500 vs 375 tokens there. Tool results also brought in more text per response, not substantially more per individual result.

On 6.3, `read` accounted for 55.7% of tool-result text and `bash` 33.5%. `chat` and `subagent` together were 0.65%; this excludes separately delivered notifications, images and tool definitions. `ast` had only one result at the cutoff. None of the worker logs in the separate `subagent-sessions` directory showed a compaction. There is little evidence for removing the message board to address this.

## Where the time went

These are medians from the last tool result to the saved compaction. They include orchestration, network time and any retries, not just generation. Pi does not persist a start timestamp for each summary request. One 6.3 event followed a final answer and was excluded from timing to avoid counting user idle time.

| Compaction in session | 6.2 pause · output tokens | 6.3 pause · output tokens |
| --- | ---: | ---: |
| First | 42 s · 1,756 (n=21) | 61 s · 2,788 (n=23) |
| Second | 78 s · 3,005 (n=7) | 126 s · 6,001 (n=11) |
| Third or later | 111 s · 4,864 (n=9) | 308 s · 14,958 (n=12) |
| All timed | 64 s · 2,271 (n=37) | 103 s · 4,204 (n=46) |

The third-or-later group is small: one 6.3 session contributed seven of its twelve entries. In that session, output grew from 3,471 to 26,284 tokens and the pause from 78 to 533 seconds. Excluding that entire session, 6.3's median was 77 seconds overall and 137 seconds on repeats. In **all 11** paired 6.3 sessions the second summary used more output tokens than the first; 10 also took longer. Across the 46 timed 6.3 events, elapsed time correlated much more closely with output tokens (Pearson r=0.99) than input tokens (0.53). Reported reasoning was only 5.2% of aggregate summary output. Switching effort alone is not the first fix I'd test.

The current Pi-config session itself had two compactions by the cutoff: **74 and 108 seconds**, at 256,044 and 257,104 tokens. The latter occurred just after this investigation started.

## Why

- Both OpenAI Astra entries advertise a 272,000-token window. Pi normally triggers above **255,616** (272,000 minus a 16,384 reserve) and preserves roughly 20,000 recent tokens **plus** the summary. All 84 saved events were above that threshold, none provided by an extension. The compaction modules in the installed Pi 1.10.0 and repo Pi 1.7.0 are identical. [Pi compaction reference](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/compaction.md); installed `pi-ai/dist/providers/data/openai.json`, `pi-coding-agent/dist/core/compaction/compaction.js:53–67,107–177,612–666`; [settings](../settings.json), [model overrides](../models.json).
- The update prompt explicitly asks to preserve all existing information, keep completed work and add new progress. It permits pruning irrelevant details but sets no short summary target. The previous summary goes back into the next request. The reserve is **not** a summary length limit. Pi uses the selected model and effort; the saved effort at all 84 events was `xhigh`. [Compaction source](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/compaction/compaction.ts); installed `dist/core/compaction/compaction.js:414–450,466–544`, `dist/core/agent-session.js:2677–2745`.
- If the cut splits a user request, Pi can summarize earlier history and then the start of that request in **two sequential calls**. This was common on both versions: 35/37 on 6.2 and 42/47 on 6.3. It adds latency but doesn't explain the increase by itself. Installed `dist/core/compaction/compaction.js:691–725`.

## First experiments, not changes made

1. Test a compact handoff that rewrites the current state rather than accumulating completed history. Target roughly 2,000–3,000 tokens, preserve constraints, decisions, unresolved work and verification evidence. Compare resumption quality as well as elapsed time. Never save a truncated summary. Pi has a `session_before_compact` hook but no separate stock summary model or effort setting.
2. Prefer narrower file reads and shell output when possible. Start a fresh session when the task genuinely changes. Leave the reserve alone: halving it would buy only 8,192 extra tokens (~3% of the threshold) and reduce overflow protection. Increasing it would compact sooner.

## Method

Local `~/.pi/agent/sessions/**/*.jsonl` entries before 2026-12-17 15:23:25 UTC. No transcript content or session IDs included here. Group by active model, count only successful assistant responses for the rate, and use `tokensBefore`, compaction `usage` and adjacent outer entry timestamps. First-compaction response/tool counts follow the saved parent chain; timing is an estimate for successful events, not an instrumented measure of failed or cancelled attempts. See installed `dist/core/session-manager.js:868–877,921–939` and [session format](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/session-format.md).

Offline cross-check: rebuilt the branch ending at each compaction's parent and ran installed Pi's `prepareCompaction` and `compact` with defaults, a dummy response function and network access disabled. All **84/84** reproduced both `firstKeptEntryId` and `tokensBefore`. Median preparation and mock summarization took about 1 ms for each model, excluding log loading, UI and real requests. No live provider benchmark or settings change.
