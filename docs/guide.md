# [pi-config](../README.md) · Guide

[Install](#install) · [Extensions](#extensions) · [Artifacts](#artifacts) · [Editing](#editing-and-reading) · [Chat](#chat-projects-and-workers) · [Dictionary](#dictionary) · [Keys](#keys) · [Tests](#check-and-test)

All the [extensions](../extensions/), [rules](../rules/), [theme](../themes/dotfiles.json), key bindings and model settings live in this repo. There are no third-party Pi packages.

## Install

From the repository root, with Node.js 22.19 or newer:

```sh
npm install -g @earendil-works/pi-coding-agent
./install.sh
pi
```

To try this configuration without changing an existing setup, run `export PI_CODING_AGENT_DIR="$HOME/.pi/try-pi-config"` first. Use the same shell for the installer and Pi. A fresh folder needs its own login.

[`install.sh`](../install.sh) links every extension, `rules/`, `agents/`, the theme, `keybindings.json`, `shortcuts.json` and `models.json` into the agent folder (`$PI_CODING_AGENT_DIR`, or `~/.pi/agent`). Run `/reload` in Pi after edits. The installer replaces conflicting symlinks and moves conflicting regular files to `.bak`. It fills in missing [defaults](../settings.json), including missing entries in `modelThinkingLevels`, `subagentTiers` and `retry`. Only `theme`, `quietStartup`, `collapseChangelog` and `defaultTools` override saved values. `./install.sh --uninstall` removes the links, but doesn’t restore backups or undo merged settings.

**Your display name:** Add `"displayName": "Avery"` to your agent folder’s `settings.json`, then run `/reload`. Your messages in the main conversation and `/chat`, and your comments and replies in newly opened artifact viewers, use that label. Remove the setting or leave it blank to show `You`. This is a display preference: saved authors and the `@you` chat address don’t change.

### Voice typing

Press **Alt+V** to dictate at the cursor. Speech recognition runs locally and needs Linux x64, PipeWire (`pw-record`), bubblewrap and Git LFS. [`voice/`](../extensions/voice/) carries the speech model and toolkit (`sherpa-onnx-node`). The installer runs `git lfs pull` if the model is missing. The rest of the configuration works without voice.

## Extensions

Tools the agent gets:

| Extension | What it adds |
|---|---|
| `subagent.ts` | Background Pi workers: message, dispatch, wait, list/status, stop, close. Optional git worktree per child, model tiers, profiles from `agents/*.md`. A child whose profile allows `subagent` can start children of its own, and closing one closes those it started. `/agents` shows activity and controls. Only guest programs need Rex. With `harness: "claude"`, `"codex"` or `"agy"` the child is Claude Code, Codex or Antigravity on my login there instead of pi: it gets a `pi-chat` command and hooks that tie it into the chat, so it hears what it is told, reports, and is woken while idle, the same as a pi child. Model and effort can be chosen for all four. The first Codex child asks in its tab to review hooks: choose **Trust all** once. |
| `best-of.ts` | `/best-of 3 <task>` has several subagents (two or more, three without a number) try the same task, each in its own worktree and branch. Each worker runs the same agreed check and reports its approach, commit, results, tradeoffs and how to try it. Pi compares them, puts matching screenshots side by side, and asks which to keep. It merges only the one I choose and checks the combined result; the other branches stay. To compare programs, say so in the task: "one each on pi, claude and codex". Needs a Git repository with a commit. |
| `chat.ts` | The chat every session and subagent in a project shares, one file per project. It has channels: everyone is in `#main`, a subagent that starts its own subagents shares a team channel with them, and agents make more. Say something in a channel, where the tags in the text decide who is told now (`@name`, `@everyone` for the channel's members, `@children`, `@siblings`, `@parent`) and a message without a tag tells nobody; the answer says who has it and who has not confirmed yet. Send a direct message that only the two of you find and write in, reply, and plan, claim, complete or block tasks, which only a channel's members change. What a session is told arrives in its conversation by itself. What agents tell each other shows in my transcript as one dim line each (ctrl+o opens it). `/chat` is my side of it, a screen of its own inside pi laid out like Slack: channels and direct messages on the left, the open channel's messages on the right, and a message's thread when I open it. `/chat @name text` says something without opening it. |
| `artifact/` | Local web pages the agent publishes for me to read, edit and comment on (documents, slides, dashboards, diagrams, canvases, whiteboards), with versions. Every quickstart asks the designer (including a delegated worker) to read and apply the best-fitting Emil skill in `~/Work/internal/.pi/skills/`. It includes a fallback layout brief when those authoring references aren’t installed. A free page gets pi's stylesheet (`/_base.css`), a small change is a few `edits` instead of a rewrite, and what fails in a page in my browser is told to the session. `/artifacts` lists them. |
| `web.ts` | `web_search` and `web_fetch`. |
| `ast.ts` | [Search and preview structural edits](#structural-edits) in any of ast-grep's 29 bundled languages. |
| `bash-output.ts` | Wraps Pi’s `bash` tool. Over 30,000 characters, the agent gets the first and last 1,000 characters and a private temporary file containing the full output. `maxChars` sets a different inline budget for one call. `!` and `!!` are unchanged. |
| `figure.ts` | Draws HTML as a picture in the transcript, in the theme’s colors. It needs Chromium or Chrome and ImageMagick (`magick`). A model that takes images is sent a half-size copy with every request while the figure is in the context, so it can correct what it drew. A figure in a chat message (`chat.ts`) is for me: other agents get the text and a note that there is a picture. |
| `go-on.ts` | When a reply stops at a colon with nothing after it, asks the agent once to carry on. |
| `graph.ts` | A graph board in the artifact workspace where I draw how I think something works. pi answers YES or NO, marks what is wrong on the board and adds what is missing; the line at the bottom talks to the session. `/graph <topic>`, `/graph check` |
| `todo.ts` | The agent's task list, in a panel above the prompt. `/todos` |
| `ask.ts` | Lets the agent ask me a question with options. |

## Artifacts

`/artifacts latest` opens this project’s latest page. `/artifacts open ID 3` inspects version 3 without refreshing its data or marking the current version as viewed. **View latest** returns to the current page. **Restore** makes a new version; if somebody published meanwhile, review their changes first. Refresh older browser tabs before trying to restore.

Prefix an open command with `pane`, for example `/artifacts pane open ID 3`, to prefer a local Renux browser when the history viewer is enabled. Pi falls back to your browser if the viewer is unavailable. Pane notifications omit the private URL.

**Browse artifacts:** `/artifacts gallery` shows a grid or compact list, pinned first. Filter by project or kind, or press **Ctrl+K** (**⌘K** on Mac) to search titles, descriptions, projects and kinds. Use the arrow keys and **Enter** to open a result. Sort by **Last updated** or **Recently opened** on this machine. Back and **All artifacts** return to the same filters and scroll position. Covers are static: canvases show up to three boards without running their scripts. Include a local `preview.png` or `preview.webp` to choose a cover instead.

**Open Pi chat** in a card’s actions or the viewer’s title menu focuses the owning local Rex pane, or resumes the verified saved chat in a new local terminal (Rex, or Ghostty on a Linux desktop). A chat already running outside Rex won’t be opened a second time. Imported artifacts with no local chat don’t show this action.

**Use one private GitHub library (optional):** Create a dedicated **private** GitHub repository (an initial README is fine). On each Pi device, install Git and GitHub CLI, run `gh auth login`, and put `{"repo":"YOUR-ACCOUNT/YOUR-ARTIFACTS"}` in `~/.pi/agent/artifact-github.json` (or your custom Pi agent directory). Run `/artifacts stop`, then `/artifacts gallery` to load the configuration. The first sync uploads **all existing published artifacts** and imports the repo’s library. Only use a repository whose writers you trust: synced HTML is still an interactive artifact. Sync checks the repository is private and uses your `gh` credentials; don't put tokens in the config.

The website stays the viewer. Open the small sync control beside **Artifacts** for the last check, **Pull now**, or **Open repository**. Opening the gallery or an artifact checks GitHub; while the server is running, local changes are batched and pushed automatically. When disconnected, you see the cached library and changes retry. Concurrent edits preserve a **(recovered copy)**; deleting wins the original ID, including against an offline edit. A delete removes the card from the current repo, **not** from Git history.

The repo stores each current artifact’s title, kind, pin, published files/assets, and saved page data under `pi-artifacts-v1/`. Original Pi version history, comments, chat, local project/session paths, reading history and live commands stay local. Downloaded content does not inherit permission to run a local command. Git records synchronized revisions; browser version numbers are local. To turn sync off, remove the config and run `/artifacts stop`. A plain browser without Pi still needs a viewer; the repo is not a public website.

**Start from an existing screen:** `/artifacts from path/to/screen.png` makes a canvas with the screenshot at its original size. Or ask Pi: “Start from `src/Settings.tsx` and compare two ways to group the controls.” A selected source file is referenced, not copied or run. Put alternatives beside the reference, and use the Play button on each board to test its browser behavior. From the chosen board’s menu, **Build this version** sends the owner the saved board, exact version, effective tweaks, project-relative target and the acceptance check you enter. It doesn’t overwrite project files. Check native behavior on the real target.

**Review an artifact:** Choose the **Annotate** icon. In a document, select a word or sentence to mark just that passage; Ctrl-click to mark the whole block. On an artboard, click the element you mean. While you type in the note beside the selection, moving the pointer won’t highlight other targets. Enter or Esc finishes the note without sending it; Shift+Enter adds a line. Each note stays editable on the page. **Send review** at the bottom right (or Ctrl/Cmd+Enter in a note) delivers the notes as one message to the artifact’s owning Pi session. The server checks the artifact ID and owning session; it does not guess from the title, project or active tab. An offline owner receives the queued review when that session resumes. Drafts stay in this browser tab across reloads; sent annotations become comment threads. On a canvas, notes point into the specific board rather than to a fixed screen position.

## Behavior and appearance

How pi behaves:

| Extension | What it does |
|---|---|
| `guard.ts` | Permissions: file checks follow links and deny protected paths. Even with `/yolo`, writes to Pi settings, project rules and Git configuration or hooks still go to the judge, as do long `web_fetch` URLs. |
| `adhd.ts` | Reply rules from `rules/adhd.md`: result first, one next step. `/adhd` |
| `stream-rules.ts` | [Scoped corrections](#scoped-corrections) for tools and optional final replies. `/omfg` |
| `vocab.ts` | Saves definitions across chats. Underlines saved phrases and explicitly bolded terms in prose. Click one for its definition, or search the full dictionary with `/vocab`. |
| `option.ts` | On a Mac whose terminal sends Option+r as "®": turns that back into alt+r, for the keys a shortcut uses. |
| `rex.ts` | Tells pi which Rex terminal pane it runs in. |
| `voice/` | Voice typing: alt+v turns it on and off. What I say appears at the cursor, dim until a pause settles it. A local model in a box with no network; the microphone is open only while voice is on, and closes after a minute of silence. |

How pi looks:

| Extension | What it does |
|---|---|
| `modal-editor.ts` | Vim keys in the prompt, a reading cursor for the transcript, and `/` or `//` completion while drafting. |
| `footer.ts`, `working.ts` | In fullscreen Pi, click `⚑ N blocked` to open the first pending decision, `● N for you` to open the first unread DM, or click the artifact badge to open `/artifacts gallery`. The working line shows time, tokens and cost. |
| `grouped.ts` | Finished groups fold to `●` with call and failure counts. Click the count to see the steps, then a step for details. `⋄` opens a Codemode script’s calls, JavaScript and output. Images appear under their source call when known, otherwise under Output. `○` opens a chat notice. Ctrl+O expands everything. `/grouped` |
| `welcome.ts` | The name, version and model in an empty session, until you type or a message arrives. |
| `hints.ts` | Dialogs and pickers without their rows of key hints. Home, End, Page Up and Page Down move through extension menus. The highlighted option stays visible when names wrap. |
| `preview.ts`, `thinking.ts` | Short tool output and folded thinking; ctrl+o opens them. |
| `bash-highlight.ts`, `diff-highlight.ts`, `script.ts`, `user-message.ts`, `pinned-prompt.ts` | Colour and layout of the transcript. |
| `tetris.ts` | `/tetris` or Alt+R opens Tetris. Esc or Alt+R closes it and pauses the game. Reopen to resume. |

`extensions/lib/` holds what several of them share.

## Background compaction

Click `≡ Context compacted` to see summary sections, then click a section to read it. Ctrl+O opens them all. `~` marks an estimate of the remaining context. A saved session without that estimate shows only the original count.

`background-compaction.ts` is on by default in Pi sessions and Pi workers. When usage reaches 90% of **Pi’s automatic compaction threshold**, it starts one summary in memory using the selected model, provider and thinking level. For a 272,000-token window with Pi's default reserve, that’s about 230,000 tokens. Nothing is replaced until Pi asks to compact above 255,616. A split turn can require two requests, just as in normal Pi.

The draft asks for [one current handoff](../notes/compaction-harnesses.md), roughly 2–4k tokens for the whole summary, shorter for simple work and longer when the details matter. That’s guidance, not a cutoff. Each draft appends all modified paths and up to 15 read-only paths after the prose. That limit is per attachment: if a split turn reuses an old summary verbatim, its older file list stays too. The full inventory remains in the checkpoint’s `details.readFiles` and `details.modifiedFiles`.

Pi keeps the draft's recent messages plus everything that arrived since. If the draft is still running, Pi waits for it at the threshold; Escape cancels the wait. Changing model, thinking level, session or branch discards the draft. Manual `/compact`, overflow recovery, virtual routers, invalid drafts and missed preparation windows use normal Pi compaction. External Claude Code, Codex and Antigravity workers manage their own context.

Unused drafts still consume provider quota. Pi 1.10 records completed unused requests as `unused_compaction`. To disable background work only, set `"backgroundCompaction": false` in `~/.pi/agent/settings.json` and run `/reload`. Disabling Pi’s automatic compaction also disables preparation. The extension uses Pi’s model registry with configured provider credentials and headers. **Turn this off if another extension relies on `before_provider_headers` for routing or access control:** Pi doesn’t expose that hook to registry requests.

## Structural edits

The guard defaults to **Deny** on permission prompts. Page through long commands before choosing **Allow**. Workers forward questions to their parent and cannot approve themselves. Pi’s `/yolo` leaves protected paths and sensitive operations guarded. Directory `grep` reserves its glob for secret exclusions, including `.env.*`; omit `glob` or search a single permitted file. Use `ast` for structural searches.

Use `find` to locate files and `ast` (ast-grep) to search code. Pi and its bundled worker profiles use `ast` instead of `grep` by default. Without `edit`, `ast` is search-only. It can find `print(x)` calls while leaving `"print(x)"` and comments alone. It matches syntax, not which definition a name refers to. A pattern can miss variants such as a call with explicit type arguments. [Benchmarks and examples](../benchmark/README.md).

```js
ast({ path: "src/app.py", pattern: "print($X)", replacement: "log($X)" })
ast({ path: "src/log.ts", pattern: "console.log($$$ARGS)", replacement: "logger.info($$$ARGS)" })
```

Omit `replacement` to search. `$X` captures one node, `$$$ARGS` a sequence. With a replacement, the first call shows the matches and proposed changes. Repeat the same arguments with the returned `apply` token to edit. Preview again if the file changes. Pi's `read` and `edit` still run their normal permission checks. Review the diff and run your normal checks; parsing doesn't guarantee correctness.

This takes one ordinary file under the working directory, without symbolic or hard links, within Pi's read limits (50 KiB, 2,000 lines). Narrow the pattern if it matches more than 100 nodes, matches overlap during replacement or the preview is too large. The [bundled CLI](../vendor/ast-grep-cli/README.md) runs only on demand, on Linux x64 (glibc 2.34+) or Apple Silicon macOS 11+. It gets the code through standard input, not file paths or the project's `sgconfig.yml`. No separate `sg` install, download or background service.

The [file extension](../extensions/lib/ast.ts) selects the parser automatically: Bash, C, C++, C#, CSS, Dart, Elixir, Go, Haskell, HCL, HTML, Java, JavaScript (including JSX), JSON, Kotlin, Lua, Markdown, Nix, PHP, Python, Ruby, Rust, Scala, Solidity, Swift, TSX, TypeScript, YAML and Zig.

## Scoped corrections

`/omfg stop casting to any in TypeScript` asks where to save a rule, sends the complaint to the selected model, then shows the proposed file and path. Nothing is written until you confirm; an existing file is never overwritten. A global save goes to `~/.pi/agent/rules/`, normally a link into **this repo**. Project rules live in `.pi/rules/` under the current directory and load only in trusted projects. No corrections are enabled by default.

You can also create `no-any.md` in either folder and `/reload`:

```md
---
scope: "tool:edit(*.ts), tool:write(*.ts)"
astCondition: "$VALUE as any"
---
Narrow the type instead of casting to any.
```

- `/omfg list` shows active rules. `/omfg test edit src/foo.ts const x = value as any` checks a sample without running it. Use `write`, `bash` or `text` for other scopes. `/omfg disable project/no-any` disables it until reload.
- Use `astCondition` for edits and writes in any of the supported languages (for example, `scope: "tool:write(*.py)"` with `astCondition: "print($$$ARGS)"`), or `condition` for a case-sensitive JavaScript regular expression (multiline, no surrounding slashes). An array means any of the patterns. A filename pattern matches at any depth; paths containing `/` are relative to the working directory.
- The first matching rule stops a proposed `tool:edit`, `tool:write` or `tool:bash` **before execution**, giving the agent the correction. An edit checks proposed replacement text, not the whole file; a write checks all new content. A rule is guidance, not a security boundary. It can't undo earlier work.
- Only `scope: text` revises a completed answer. A match can cost one extra request to the same model, with the draft and correction but no tools or other chat history. You may see the original while it streams. Pi keeps it if the rewrite fails, is interrupted or still matches. It does not interrupt the token stream.

## Editing and reading

The main prompt shows `❯` for a message. Press `!` at an empty prompt to start a shell command, even in Vim normal mode. The marker and borders turn green. Backspace deletes the command text first. When only `!` remains, press Backspace once more to return to `❯`.

`!command` shares the result with the model and continues the conversation automatically, even on a nonzero exit code. If the agent is busy, Pi saves the results for one follow-up when it finishes. Cancelling a command doesn’t trigger a turn. Use `!!command` to keep the output out of model context and skip the follow-up.

Pi asks for targeted reads, shorter shell output for noisy commands and a look at the saved log rather than another run. [Why keep native file paging and shell recovery?](../notes/tool-output-harnesses.md)

In insert mode, type `/` at the start of any line or after a space to see commands. For example, `explain /mod` → Tab inserts `/model` without sending the draft. A command at the start of the prompt still runs as usual. Skills appear by their short name, for example `/review`. If another command owns that name, use `/skill:review` to run the skill. Type `//` to list the current directory, or `//extensions/` to list that folder. Commands use the accent color in the prompt; file and folder paths use the link color, even after completion. Tab or Enter on a folder immediately lists its children. Keep choosing folders to descend. Files selected with `//` or `@`, dropped files and pasted file lists show short links like `[../file.ts]` or `[Image #1]`. Move into a link to edit the underlying path. Pi sends the path, not the label. Shell commands keep paths visible. Slashes inside words and URLs don’t open either menu.

Press Esc just after sending a text prompt to take it out of the current thread and edit it again. Attached comments return as editable numbered chips on their original passages, with only your draft text in the prompt. This works while Pi is waiting for the first response, not after it has streamed text or thinking or begun a tool call. It won’t overwrite a new draft or queued input. The abandoned turn remains accessible in `/tree`.

The main conversation and `/chat` share author badges, timestamps, Markdown, highlighted @mentions, and quoted comments. In fullscreen Pi and `/chat`, mouse-selected text stays highlighted until the next scroll, click, or keystroke. Clearing the highlight leaves the clipboard alone. Code boxes and tables are centered, with note numbers in the margins. Click a dashed code box, or highlight the whole box with `{` or `}` and press `y`, to copy the original code with indentation and blank lines intact. `Copied` appears in the input box’s top-right border, above the Vim mode label. Tool groups and thinking controls stay in the main conversation; channels and replies stay in `/chat`.

In fullscreen Pi and `/chat`, press `f` in normal mode and type a character to jump to it in the visible conversation. If there are several matches, type the label on the one you want. Tab cycles through crowded rows of labels; Backspace backs up and Esc cancels the jump. Your draft stays in place.

In the main fullscreen conversation, reading pauses automatic scrolling as new output arrives. Use the wheel to scroll without moving the reading cursor. If the cursor leaves the screen, Pi returns to normal mode, and scrolling back won’t restore the selection. This doesn’t interrupt an open comment. Page Up/Down and Ctrl+B/F move the cursor with the page, keeping four rows of context. Ctrl+U/D move half a page.

In `/chat`, the wheel scrolls the column under the pointer. The arrow keys pick a different message and leave reading mode. Unsent comments stay with the draft in their original project, channel, thread, or direct message, even if you close and reopen `/chat`.

In normal mode, `[`, `]`, `{`, or `}` enters reading mode even with an unfinished prompt or `/chat` draft. Esc returns to the same place in the draft. In reading mode, `{` and `}` jump to a paragraph and highlight it, including the spaces between sentences. `[` and `]` jump by sentence. Other movements highlight only the sentence under the cursor (one cell in a table, one line in code). Only your messages and agent replies are selectable. `j` and `k` skip blank lines, tool output, thoughts, and notifications; `y` copies the highlight. Press `v` or `V` to start a selection, then move in either direction, even across messages. `y` copies the selection and `c` comments on it. Esc clears the selection first; another Esc returns to the draft. Comment colors skip the current theme accent, including other theme colors that display as the same terminal color. The comment and `/chat` editors grow to five visible rows, counting wrapped lines, then scroll with the cursor. Enter saves the whole comment; Ctrl+D discards it. Click a numbered chip above your draft to bring its passage into view and edit the unsent comment.

## Chat projects and workers

Pi starts workers without being asked in two cases: a job splits into at least two independent parts, or a risky change needs a fresh review. It does the rest itself, because a single worker rarely saves time. Ask for one whenever you want it.

By default, a worker gets a whole problem, its scope and a way to check the result. It chooses how to do the work, talks to peers, tests and fixes its part, and can ask for a fresh review. A Pi worker with the `subagent` tool can start its own team; a worker without it can ask in chat. There is no configured ceiling on workers, nesting, attempts, worker turns, plan size or reopening failed tasks. Names still need lowercase letters, digits, `_` or `-` and must work as file and branch names. Active workers use memory and model quota. Start `pi` as usual: Pi workers don’t open terminal tabs. A permission question appears in the main Pi session with the worker’s name. If no interface is available, the worker cannot grant itself permission.

**Working in parallel:** Ask Pi to “have api and ui work separately, then have verify check both together.” For one worker, `agent` + `profile` + `message` is enough; follow up with `agent` + `message`. A profile with no model or effort preset defaults to the standard tier. For a batch the parent calls `subagent` like this:

```json
{
  "action": "dispatch",
  "workers": [
    { "agent": "api", "profile": "backend", "task": "Implement and test the endpoint" },
    { "agent": "ui", "profile": "frontend", "task": "Implement and test the form" },
    { "agent": "verify", "profile": "tester", "task": "Test the form against the endpoint", "needs": ["api", "ui"] }
  ]
}
```

Use fresh names and list each dependency first. Pi claims ready tasks and starts their workers. A worker can complete the task explicitly in chat or end with `Outcome: succeeded` or `Outcome: failed`. A failure keeps dependents waiting. Use explicit `chat complete` for ordinary tasks: a labelled final answer only settles an assigned dispatch.

**After a restart:** open the same saved session, project and branch. `/agents` lists saved workers and paused assignments. A follow-up by name without a profile reopens the worker’s transcript. For a failed assignment, reopen the task and send its ID back to its original worker after the previous run has stopped. `/agents continue` rechecks the saved plan and resumes queued assignments; it doesn’t rerun finished tasks or infer launch instructions from chat. Review an interrupted command before retrying it. If setup was interrupted or a profile or checkout changed, inspect the retained work and start a fresh batch if needed. Guest tabs stay open.

**Without history:** `pi --no-session` uses temporary team files and does not create saved worker transcripts. These workers can’t sleep and resume, reopen saved conversations or start guest programs. Keep the parent open and move any files you want to keep out of `$TMPDIR`. Ordinary shell edits and published artifacts are not undone.

Shell-capable workers, editors and guest programs in a batch need a Git repository with a commit. They get separate worktrees. Pi combines the input commits it observed, then carries over the parent’s uncommitted changes. A conflict, changed branch or unexpected uncommitted edit stops that launch. No automatic merge touches your checkout. Use `subagent` with `action: list` to see the branches. These worktrees separate edits; they don’t restrict what a shell can access.

The parent uses the worker’s report (result, checks, open issues) rather than repeating each step. It resolves decisions across tasks, investigates missing or conflicting evidence, makes sure tricky or sensitive changes get independent review, and checks that the parts work together. These are instructions, not new permissions or enforced steps. Say “do this yourself” or “run each check again yourself” to change the workflow for a task.

The model can ask the `chat` and `subagent` tools for `help` without starting a project. Long successful worker notices can arrive as excerpts with a link to the thread. Open it in `/chat`, use `chat` with `action: read` and the thread ID, or use `pi-chat read ID` as a guest. Reopening a task keeps previous results there. Failures, blocked tasks, ordinary messages and direct questions aren't excerpted. Consult the full report for caveats before a consequential decision.

**What was actually observed:** Worker reports and completed or failed tasks keep the original text and structured fields (`outcome`, `result`, `checks`, `open`, `preview` when supplied). A separate `observed` record holds recognized check names and exit codes, plus the before/after Git commits and changed paths within the project folder when HEAD moved. Isolated batch workers also record an unchanged HEAD so a later worker can verify the same commits. The chat shows a compact summary. This is a per-run snapshot, not attribution: it omits uncommitted work and can include other people's commits in a shared checkout. `/best-of` uses separate checkouts.

The collector doesn't copy shell arguments, output or environment values. It recognizes common direct commands such as `npm test`, `node --test`, `pytest`, `go test` and `cargo test`, common test scripts and wrappers like `timeout`, `uv run` and `xvfb-run`. One shell call can include several checks. An exit code that can’t be attributed to a check stays unknown. Guest programs vary: Claude and Codex hooks can identify check commands, but a missing exit code stays unknown. Claude’s failure hook still marks the tool as failed. Antigravity supplies no per-command result here. A zero exit doesn't prove the agreed test ran against the final commit. Missing evidence isn't a pass.

Pi sessions in the same folder need not share a chat. When a parent first needs chat or workers, it can list local projects, resume one by ID when the request matches its unfinished work, or create a new named project. It should ask rather than guess between plausible matches. A resumed Pi session remembers its choice; children inherit it, including from another checkout. Joining a project does not claim tasks or restart workers. Old folder chats remain available in place.

- `/chat` (Alt+C) shows a channel’s tasks among its messages. Click one, or press Enter on it, to open its thread. `▶` means work is in progress. For a decision press `1`–`9`, or type `/pick 12` and Enter in the thread for a longer list.
- When I send a DM to a Pi session or worker, its final answer comes back to that DM unless it already answered there. A reply to me doesn’t replace an in-progress worker’s report. Guest programs still need to reply explicitly.
- A worker’s name is in its own color wherever it stands, also under the task it has (`omp is on it`). The **Agents** list in the sidebar shows each worker’s profile after its name, unless the two are the same.
- A channel’s `●` count is its new posts, tasks and results, plus replies in threads where you wrote or were named. Opening the channel clears all but those replies; open the thread or DM to clear them. Previewing or scrolling doesn’t mark anything read.
- `/project list` shows this folder's projects. Previewing one does not join it. Use the picker or `/project join <id>` to switch, or `/project new <name>` to create one. A parent with open tasks or workers stays in its project; start another Pi session for unrelated work.
- In `/agents`, choose **Recent activity** for assistant replies and tool names. Inside Rex, **Watch in Rex (read only)** opens a viewer only when requested. Closing that viewer does not stop the worker. Use `/chat` for messages, `/agents stop NAME` to pause a worker and its descendants, or `/agents close NAME` to close them.
- `/agents` and `/chat` group completed workers under **Finished**. A finished Pi worker releases its process after 30 idle seconds unless pinned with **Keep open**. A new delivery wakes it with the same saved conversation, profile and checkout. Open tasks, live descendants and pending input prevent sleep. Sessions are under `<agentDir>/subagent-sessions/<project>`. Explicitly closing a worker ends its descendants too; reusing the name starts fresh.
- The parent Pi checks Claude Code tabs every 30 seconds, starting a fresh 5-minute grace period on reload. It closes only a background tab where Rex reports Claude is done and shows a recognizable empty prompt. Rex sees the screen, not the editor’s hidden state: pin the worker if you want to return to it. Suggested replies are off for new Claude workers so Pi needn’t guess whether text is a draft. Codex and Antigravity still need manual closure.
- The daily cleanup only removes verified Pi-created checkouts unused for 7 days. It keeps active, sleeping and resumable workers’ checkouts, checkouts in use, unreferenced commits, and any uncommitted or ignored files, even inherited drafts or build outputs. It never deletes branches. Manual close can remove a clean checkout and a branch Pi created that’s merged into the parent. If a checkout is missing, restore the original or start a fresh worker; Pi won’t guess what edits it held. `<agentDir>/worktree-clean/last.json` says what went and why the rest stayed. To only look: `node extensions/lib/worktree-clean.ts ~/.pi/agent --dry-run`.

## Dictionary

- In replies and `/chat`, Pi underlines a saved phrase like “memory address” automatically. A single word like “address” needs to be bolded on its own. Each definition gets one link per paragraph, list item or table cell. Headings, code and existing links keep their own formatting.
- Press Alt+W to search the full dictionary or click an underlined term for its definition. Esc returns to the chat and your draft. Links inside the dictionary still include related single words.
- In the dictionary, press Enter or click **More** for a short explanation and one worked example. When a picture helps, the model draws it to fit the example (a number line, a cutaway, a timeline, etc.). These are static SVG images with a text alternative for narrow or text-only terminals. Scroll with the wheel, arrows or Page Up/Down. In both short definitions and expanded explanations, click an underlined phrase (including its spaces) or select it with Tab and press Enter. Esc goes back one level, keeping your place; Alt+W closes the dictionary.
- The optional `<agentDir>/vocab-links.json` maps alternate spellings to existing entries. `aliases` applies across the dictionary and chat, while `lessons` maps a particular source term to its own labels and destinations. For example, “automated tests” can open “automated test” everywhere, while “keys” can mean different things in database and AI lessons. These links share the destination's saved explanation. When a longer phrase covers a shorter related term, the shorter one remains available at the end of the lesson under **Related**.
- If no saved explanation exists, the first expansion sends only the term and its short definition to the selected model in a separate request. This uses the model but adds nothing to the conversation. The explanation and any diagram are saved in `<agentDir>/vocab-explanations/` for reuse across sessions without another request. If you go back while it loads, the lookup still finishes in the background.

## Keys

- [`keybindings.json`](../keybindings.json): Pi's own keys (moving in lists with Ctrl+J/K, folding the session tree).
- [`shortcuts.json`](../shortcuts.json): the keys of my extensions. An empty value means no key.

| Name | Default | What it does |
|---|---|---|
| `chat` | alt+c | Open and close project chat. |
| `tetris` | alt+r | Open and close Tetris. |
| `vocab` | alt+w | Open and close the dictionary. |
| `todo` | alt+t | Open and close the todo panel. |
| `artifact` | alt+o | Open this project's latest artifact in the browser. |
| `voice` | alt+v | Turn voice typing on and off. |

## Settings this config reads

Pi can skip its trust prompt in folders with no native project resources. This configuration doesn’t take that as permission for project `AGENTS.md`, profiles, rules or skills. If you trust the folder, start Pi with `-a` to approve it for this run. `-na` refuses project context; `-nc` omits global instructions too. Same-folder Pi workers inherit the decision. A new checkout does not inherit approval for its own instruction files. See [Rip comparison and remaining differences](rip-parity.md).

In pi's `settings.json`:

    "subagentTiers": {
      "quick": {
        "model": "openai/gpt-6-luna", "thinking": "low",
        "claude": { "model": "haiku" },
        "codex": { "model": "gpt-6-luna" }
      }
    }

maps a subagent tier (`quick`, `standard`, `deep`, `ultra`) to a model and a
thinking level. The tier's own `model` is for pi; `claude`, `codex` and `agy`
name theirs under their own key, as that program spells it (`agy models` lists
Antigravity's). Without a model a pi child runs on the main agent's, another
program on its own default, and the tier sets only how hard it thinks.

Every new subagent must have a profile, so it starts with a clear role. This repo
brings nine, in [`agents/`](../agents): `frontend` (works by the Emil design
skills), `backend`, `debugger` (slowness too), `reviewer` (security too),
`tester`, `writer`, `scout`, `researcher`, and `general` for what fits none of them. A description with a colon in it needs
quotes; Pi warns at the start about a profile it cannot read.

Subagent profiles are Markdown files in `~/.pi/agent/agents/` (and `.pi/agents/`
in a trusted project):

    ---
    description: reads code and reports, never edits
    harness: pi
    tools: read, ast, find, ls, chat
    effort: medium
    ---
    You only read files. Report what you found with file paths.

Everything but the description may be left out. `harness` is `pi` unless it says
`claude`, `codex` or `agy`; `model` and `effort` (`thinking` means the same)
apply to all four; `tools` only applies to pi. Legacy `max_turns` is ignored.

`skills: emil-ui-review, db-*` gives a worker its own skills: it sees these and
no others, in every program. Name a skill by its folder, by a start with `*`, or
by a path; `skills: []` means none. A start with `*` leaves out skills marked
`disable-model-invocation`, so name those in full. Without the line it sees the skills any
session there sees. Pi looks in the project's `.pi/skills` and `.agents/skills`
(when it is trusted), in `~/.pi/agent/skills`, in `~/.agents/skills`, and then in
the folders of `subagentSkillFolders` in `settings.json`. It says so when one is
not found, and starts the worker without it. Claude Code, Codex and Antigravity
get copies and a list in their instructions, with their own skill list switched
off for that worker. Skills inside an Antigravity plugin stay visible.

The bundled Pi workers keep `chat` and ask the lead for user decisions and further delegation. Profiles can still opt into extra tools. `frontend` keeps `artifact`. For UI checks, `tester` can use the project's own browser tests.

`frontend` has the Emil design skills, `reviewer` `emil-ui-review`, `writer` `emil-unslop-writing` and `debugger` `emil-performance`. Workers see just the first sentence of each Emil description; the skill files are unchanged. `general` and `backend` get `ponytail` and `commit-handoff`. The skills themselves are outside this repo.

## Check and test

    npm install      # pi and TypeScript, for the checks only
    npm run check    # typecheck every extension against the installed pi
    npm test         # run the real pi against a scripted stand-in model

The tests start pi in RPC mode with a temporary agent folder
(`test/harness.mjs`), so they never touch `~/.pi` and cost nothing. The
worker tests run real Pi children without Rex. Only the optional viewer test
needs a temporary Rex session. After a Pi update, run both: `check` finds API changes, `test` finds changed behaviour.

## Where this came from

The extensions started in my dotfiles. I then rewrote pi in Zig as "pizza",
with these extensions compiled in and three new features: subagents, the
project board and artifacts. The board has since become the chat, and Pi subagents now run in the background. This repo brings those three back to pi as
extensions, so pi stays the thing someone else maintains.
