# pi-config

My configuration for [pi](https://pi.dev), the terminal coding agent
(`@earendil-works/pi-coding-agent`): extensions, rules, theme, key bindings
and model settings. Everything pi loads beyond itself is in this repo; there
are no third-party pi packages.

## Install

    npm install -g @earendil-works/pi-coding-agent   # pi itself
    ./install.sh                                     # link this repo into ~/.pi/agent

`install.sh` links every extension, `rules/`, the theme, `keybindings.json`
and `models.json` into the agent folder (`$PI_CODING_AGENT_DIR`, or
`~/.pi/agent`), so an edit here is live after `/reload` in pi. The keys in
`settings.json` are merged into pi's own settings file, because pi writes to
that file too. `./install.sh --uninstall` removes the links.

`voice/` carries its speech model and toolkit (`sherpa-onnx-node`, Linux on
x64) in this repo. Their big files are stored through Git LFS, so a clone
needs `git-lfs`; `install.sh` runs `git lfs pull` when they are missing.

## Extensions

Tools the agent gets:

| Extension | What it adds |
|---|---|
| `subagent.ts` | Named child agents, each a pi in its own Rex tab that I can watch and type into: message, wait, status, stop, close. Optional git worktree per child, model tiers, profiles from `agents/*.md`. A child can start children of its own, and closing one closes those it started. `/agents` lists them and goes to one's tab. With `harness: "claude"` the child is Claude Code on my Claude login instead of pi: it gets a `pi-chat` command and hooks that tie it into the chat, so it hears what it is told, reports, and is woken while idle, the same as a pi child. Needs Rex. |
| `chat.ts` | The chat every session and subagent in a project shares, one file per project. It has channels: everyone is in `#main`, a subagent that starts its own subagents shares a team channel with them, and agents make more. Say something in a channel, where the tags in the text decide who is told now (`@name`, `@everyone` for the channel's members, `@children`, `@siblings`, `@parent`) and a message without a tag tells nobody; the answer says who has it and who has not confirmed yet. Send a direct message that only the two of you find and write in, reply, and plan, claim, complete or block tasks, which only a channel's members change. What a session is told arrives in its conversation by itself. What agents tell each other shows in my transcript as one dim line each (ctrl+o opens it). `/chat` is my side of it, a screen of its own inside pi laid out like Slack: channels and direct messages on the left, the open channel's messages on the right, and a message's thread when I open it. `/chat @name text` says something without opening it. |
| `artifact/` | Local web pages the agent publishes for me to read, edit and comment on (documents, slides, dashboards, diagrams, canvases, whiteboards), with versions. A free page gets a design guide and pi's stylesheet (`/_base.css`), a small change is a few `edits` instead of a rewrite, and what fails in a page in my browser is told to the session. `/artifacts` lists them. |
| `browser.ts` | A sandboxed Chromium the agent drives and I can watch. `/browser` |
| `web.ts` | `web_search` and `web_fetch`. |
| `figure.ts` | Draws HTML as a picture in the transcript. |
| `graph.ts` | A bare board in the browser where I draw how I think something works. pi answers YES or NO, marks what is wrong on the board and adds what is missing; the line at the bottom talks to the session. `/graph <topic>`, `/graph check` |
| `todo.ts` | The agent's task list, in a panel above the prompt. `/todos` |
| `ask.ts` | Lets the agent ask me a question with options. |

How pi behaves:

| Extension | What it does |
|---|---|
| `guard.ts` | Permissions: secrets are denied, risky calls go to a judge model and then to me. `/yolo` |
| `adhd.ts` | Reply rules from `rules/adhd.md`: result first, one next step. `/adhd` |
| `vocab.ts` | Collects the jargon a reply defines into a dictionary. `/vocab` |
| `option.ts` | On a Mac whose terminal sends Option+r as "®": turns that back into alt+r, for the keys a shortcut uses. |
| `rex.ts` | Tells pi which Rex terminal pane it runs in. |
| `voice/` | Voice typing: alt+v turns it on and off. What I say appears at the cursor, dim until a pause settles it. A local model in a box with no network; the microphone is open only while voice is on, and closes after a minute of silence. |

How pi looks:

| Extension | What it does |
|---|---|
| `modal-editor.ts` | Vim keys in the prompt, a reading cursor for the transcript, and `/` or `//` completion while drafting. |
| `footer.ts`, `working.ts` | A one-line footer; the working line shows time, tokens and cost. |
| `grouped.ts` | A turn as one tree: a summary line, then a line per tool call, thought and remark, in order. Click a line to open it. `/grouped` |
| `welcome.ts` | The picture an empty session opens with: a turning pizza behind the name and version. |
| `hints.ts` | Dialogs and pickers without their rows of key hints; the slash list as "/name  what it does". |
| `preview.ts`, `thinking.ts` | Short tool output and folded thinking; ctrl+o opens them. |
| `bash-highlight.ts`, `diff-highlight.ts`, `script.ts`, `user-message.ts`, `pinned-prompt.ts` | Colour and layout of the transcript. |
| `fidget.ts` | Letter rain, ember and Tetris while waiting. `/fidget`, `/tetris` |

`extensions/lib/` holds what several of them share.

In insert mode, type `/` at the start of any line or after a space to see commands. For example, `explain /mod` → Tab inserts `/model` without sending the draft. A command at the start of the prompt still runs as usual. Type `//` to list the current directory, or `//extensions/` to list that folder. Commands use the accent color in the prompt; file and folder paths use the link color, even after completion. Tab or Enter on a folder immediately lists its children. Keep choosing folders to descend; choosing a file leaves its relative path in the draft. Slashes inside words and URLs don’t open either menu.

Press Esc just after sending a text prompt to take it out of the current thread and edit it again. This works while Pi is waiting for the first response, not after it has streamed text or thinking or begun a tool call. It won’t overwrite a new draft or queued input. The abandoned turn remains accessible in `/tree`.

In normal mode, `[`, `]`, `{`, or `}` enters reading mode even with an unfinished prompt or `/chat` draft. Esc returns to the same place in the draft. In reading mode, `{` and `}` jump to a paragraph and highlight it, including the spaces between sentences. `[` and `]` jump by sentence. Other movements highlight only the sentence under the cursor (one cell in a table, one line in code). `j` and `k` skip blank lines; `y` copies the highlight. Press `c` to comment on the highlighted passage. The comment and `/chat` editors grow to five visible rows, counting wrapped lines, then scroll with the cursor. Enter saves the whole comment; Ctrl+D discards it.

## Chat projects and workers

Pi sessions in the same folder need not share a chat. When a parent first needs chat or workers, it can list local projects, resume one by ID when the request matches its unfinished work, or create a new named project. It should ask rather than guess between plausible matches. A resumed Pi session remembers its choice; children inherit it, including from another checkout. Joining a project does not claim any tasks or revive closed tabs. Old folder chats remain available in place.

- `/chat` (Alt+C) shows **Project: name**. A dot and count beside **Direct messages** and each conversation show incoming unread messages. Opening the conversation reads them; highlighting it does not.
- `/project list` shows this folder's projects. Previewing one does not join it. Use the picker or `/project join <id>` to switch, or `/project new <name>` to create one. A parent with open tasks or workers stays in its project; start another Pi session for unrelated work.
- `/agents` lists active workers and groups finished ones under **Show finished**. Choose **Keep open** to pin a Pi worker. A finished Pi worker can close its tab after 30 idle minutes; a follow-up starts the clock over. It won't close during an active run, with a draft, open tasks, live descendants, or a dirty or unmerged worker checkout. Auto-close keeps its transcript (in `<agentDir>/subagent-sessions/<project>`), project chat, and checkout. Claude Code worker tabs are manual-close because Pi can't reliably inspect their editor state.

## Keys

- `keybindings.json`: pi's own keys (moving in lists with ctrl+j/k, folding the session tree).
- `shortcuts.json`: the keys of my extensions. An empty value means no key.

| Name | Default | What it does |
|---|---|---|
| `fidget` | alt+r | Open and close the toys. |
| `tetris` | none | Open the toys on Tetris. |
| `vocab` | alt+w | Open and close the dictionary. |
| `todo` | alt+t | Open and close the todo panel. |
| `artifact` | alt+o | Open this project's latest artifact in the browser. |
| `voice` | alt+v | Turn voice typing on and off. |

## Settings this config reads

In pi's `settings.json`:

    "subagentTiers": { "quick": { "model": "openai/gpt-6-luna", "thinking": "low" } }

maps a subagent tier (`quick`, `standard`, `deep`, `ultra`) to a model and a
thinking level. Without it a child runs on the main agent's model, and the
tier sets only how hard it thinks.

Subagent profiles are Markdown files in `~/.pi/agent/agents/` (and `.pi/agents/`
in a trusted project):

    ---
    description: reads code and reports, never edits
    tools: read, grep, find, ls
    thinking: medium
    max_turns: 30
    ---
    You only read files. Report what you found with file paths.

## Check and test

    npm install      # pi and TypeScript, for the checks only
    npm run check    # typecheck every extension against the installed pi
    npm test         # run the real pi against a scripted stand-in model

The tests start pi in RPC mode with a temporary agent folder
(`test/harness.mjs`), so they never touch `~/.pi` and cost nothing. The
subagent tests open real children in a Rex session of their own, which
nobody is shown and which is removed afterwards; without the `rex` command
they are skipped. After a pi
update, run both: `check` finds API changes, `test` finds changed behaviour.

## Where this came from

The extensions started in my dotfiles. I then rewrote pi in Zig as "pizza",
with these extensions compiled in and three new features: subagents, the
project board and artifacts. The board has since become the chat, and a
subagent a tab in Rex. This repo brings those three back to pi as
extensions, so pi stays the thing someone else maintains.
