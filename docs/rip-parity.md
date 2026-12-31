# Pi and Rip: what matches and what still differs

This is a behavior comparison, not a second runtime. The inventory used Rip’s 306 checked feature stories, its history and local changes. The checks below cover groups of behaviors, not 306 individual end-to-end tests. See the [guide](guide.md) for commands and settings.

## Checked in the Pi configuration

| Area | Checks |
| --- | --- |
| Install and startup | Fresh install, upgrade and repeat render; saved model, thinking levels, retry and worker preferences; trusted, refused and no-context starts; project rules and role discovery. |
| Prompt and reading | Comment editors up to 64 columns wide and previews sized to fit the text, note-only follow-ups and take-back, destination-local undo, paste and Unicode edits, file paths and completions, selection and scroll anchoring, dictionary, pinned prompts, menu paging and approval focus. |
| Activity | Native tool results, nested calls, counts and failures, thoughts, chat and compaction, interrupted calls, replay and branch changes. |
| Tools | Private shell folders and spill logs, truncation and exit status, protected files and previews, permission defaults, worker questions and long fetch URL checks. |
| Teams | Background Pi processes, explicit tools, saved and unsaved sessions, sleep and restart, profile changes, dependency checks, failed inputs, retry, explicit continuation, cancellation, ownership, report retention, private replies, decisions and drafts. |
| Git | Isolated commits, combined inputs, conflicts, changed heads, copied drafts, replaced checkouts, ignored files, hidden index edits and branch ownership. Pi does not merge into the parent. |
| Artifacts | Historical read-only views and stale-restore refusal, versioned commands and browser fallback. Local pane launch and its private URL handoff were tested with a mock launcher. |

The suite ran with the repo’s Pi 1.7.0 and installed Pi 1.12.0 dependencies, plus targeted checks through the installed bundled CLI. Model requests used a local scripted provider. Terminal input tests exercised Pi components, not a human operating every terminal. Speech transcription needs its optional local toolkit and model. Real provider logins, remote sync, third-party guest programs and the live graphical viewer were not certified by these checks.

## Deliberate differences

- Pi puts table comment numbers in the selected cell’s spare space, using just the digits in tight cells. Only cells without room for the number use the margin, where Rip places all table numbers. Code comments still use the margin.
- Pi retains its protected settings, secret, rule, hook and long fetch URL checks in `/yolo`. Rip’s bypass is not a switch for Pi. Pi’s `scout` and `researcher` keep their existing tool lists; the comparison expecting `grep` on both does not pass. No extra permissions were granted. Native directory grep has one glob, reserved for exclusions.
- Pi uses its own compaction and image defaults, platform rendering, model catalog, sign-in and slash commands. Ordinary workers don’t need Rex. Claude Code, Codex and Antigravity still use Rex tabs; guest cost can be unknown.
- Cleanup preserves **all** uncommitted copies, even duplicates. Earlier comparison probes expecting a duplicate draft to be force-deleted no longer match this policy. Merged sleeping checkouts stay available. Missing checkouts are not rebuilt from a branch, and ignored compiler outputs are not automatically reclaimed.

## Not equivalent or not verified

- Pi exposes bulk queue restoration, not Rip’s per-message and per-image edit/delete controls. Reader positions are anchored within the current conversation, not guaranteed across arbitrary transcript replacement.
- Pi’s core owns log writing, crash recovery and model scope editing. It does not provide Rip’s exclusive single-writer session lock, terminal crash restart or lossless editing of every unresolved model pattern. Rust-specific startup, maintenance and migration commands are not installed here.
- Saved plans require the original parent session and explicit continuation. Chat history alone never runs a worker. A crash during checkout preparation may need manual inspection. Native message submission can fail asynchronously without a receipt; inspect the project thread for the authoritative result.
- The local pane command is conditional. There is no independent Pi equivalent to Rip’s graphical history protocol, scoped publish-time preview renderer or complete URL-free graphical projection. Ordinary browser links remain private access links. Don’t share them.
