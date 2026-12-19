# How coding agents limit tool results

19 December 2026 · Pi 1.10.0 installed locally. Source links pin the versions checked; Claude Code links use Anthropic’s live reference.

**Page files, keep both ends of logs, and tell the model exactly how to recover the middle.** These are deterministic excerpts, not model-written summaries. A limit on one result does not bound a parallel batch or a whole user turn.

| Harness | Reading files | Commands and recovery |
| --- | --- | --- |
| Pi 1.10.0 | [2,000 lines or 50 KiB][pi-caps], whichever comes first. [Returns the next `offset`][pi-read] even after an explicit `limit`. A single oversized line gets a byte-range suggestion instead. | [Native Bash][pi-bash] shows the tail at those limits and reports the temporary file or save error. Nonzero exits include the code. [Structured output][pi-structured] uses a separate [1 MiB limit][pi-size]: [both ends][pi-ends] above it, **not** a complete backup. |
| Claude Code | [Token-limited pages][cc-read] with `offset`/`limit`. A whole-file request may get a partial first page; over 256 KB, narrow the request. `allow_large` can use remaining context for text. | [Valid results][cc-bash]: roughly 30k characters inline, then up to 2k preview plus a file capped at 64 MiB. Failures: roughly 10k head/tail **without a path**. Locally those ends come from the read-back window (first 30k by default), not necessarily the actual log tail. |
| Codex CLI | On the [shell path][cx-shell], select ranges in the command. `max_output_tokens` limits output, not line numbers. Direct shell defaults to 10k tokens; nested Code Mode calls can return more to the script. | [Capture retains both ends and marks omissions][cx-output]. [Exit code or live session ID][cx-result] is separate. Code Mode can [store a captured value and emit slices][cx-mode]; `wait` returns new output, not discarded bytes. Don’t assume a full-log path. |
| OpenCode | [2,000 lines or 50 KiB][oc-read], [explicit next offset][oc-next]. | [Same defaults][oc-limits] for shell output. [Reads the ends from the saved file][oc-shell], marks the cut and path, and flags incomplete writes. [Exit, signal and timeout notices][oc-status] are separate from command text. |

## What an aggregate budget covers

- **One batch:** Codex Code Mode [shares the output budget][cx-budget] across text emitted since the last yield, including terminal error text, with separate error status. Each `exec` or `wait` [defaults to 10k tokens][cx-mode]. That is not 10k per nested tool or per user turn.
- **Accumulated history:** [Pi’s compaction trigger][pi-context], [Claude’s auto-compaction][cc-context] and [OpenCode’s input reserve][oc-context] address a filling context window. Gemini CLI’s [masking service][gem-mask] instead protects roughly 50k recent tool tokens and waits for 30k eligible older tokens before [saving text and substituting previews][gem-save]. Don’t copy that history rewrite for Astra: [OpenAI recommends shortening before first delivery][prefix].

## Smallest change worth considering here

Keep native `read` and request targeted ranges. The [existing wrapper](../extensions/bash-output.ts) already uses 30k characters inline, then a 2k head/tail preview and a path, with `maxChars` up to 128k. Pi’s own line or byte cap can still trigger first. Keep its spill file, explicit override, exit code and fallback on save failure. Never rerun a command just to recover its output.

If large failures often require opening the log, try **10k characters instead of 2k for the failure preview only**, still with a path. Measure follow-up reads and total model input, not just preview length. Before adding a shared counter, check the sum of results returned together: four 29k-character successes already pass through individually. Prefer smaller requested ranges over another summarizer or storage layer.

[pi-caps]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/tools/truncate.ts#L11-L12
[pi-read]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/tools/read.ts#L310-L339
[pi-bash]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/tools/bash.ts#L368-L400
[pi-structured]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/tools/bash.ts#L418-L464
[pi-size]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/tools/bash.ts#L24
[pi-ends]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/tools/output-accumulator.ts#L119-L163
[pi-context]: https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/src/core/compaction/compaction.ts#L267-L270
[cc-read]: https://code.claude.com/docs/en/tools-reference#large-files
[cc-bash]: https://code.claude.com/docs/en/tools-reference#output-limits
[cc-context]: https://code.claude.com/docs/en/context-window#what-survives-compaction
[cx-shell]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/tools/handlers/shell_spec.rs#L18-L64
[cx-output]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/unified_exec/output.rs#L25-L62
[cx-result]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/core/src/tools/handlers/shell_spec.rs#L206-L234
[cx-mode]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/code-mode-protocol/src/description.rs#L32-L64
[cx-budget]: https://github.com/openai/codex/blob/8aedba0c4f5e0f52abb8e49388d9cc8b1f84ec1e/codex-rs/code-mode-runtime/src/output/output_render.rs#L21-L81
[oc-read]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/tool/read-filesystem.ts#L12-L18
[oc-next]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/tool/plugin/read.ts#L411-L437
[oc-limits]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/tool-output.ts#L14-L15
[oc-shell]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/shell.ts#L895-L980
[oc-status]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/shell/result.ts#L54-L76
[oc-context]: https://github.com/anomalyco/opencode/blob/22691cd79e610249e5c3a2f1a971ea765c134dec/packages/core/src/session/compaction.ts#L1359-L1367
[gem-mask]: https://github.com/google-gemini/gemini-cli/blob/1f9ca729b84e7ef536bb964110d99253fb11cd7e/packages/core/src/context/toolOutputMaskingService.ts#L24-L66
[gem-save]: https://github.com/google-gemini/gemini-cli/blob/1f9ca729b84e7ef536bb964110d99253fb11cd7e/packages/core/src/context/toolOutputMaskingService.ts#L174-L251
[prefix]: https://developers.openai.com/api/docs/guides/keep-prefix-unchanged
