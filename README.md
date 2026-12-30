<h1 align="center"><img src="docs/images/slice.png" width="36" alt=""> pi-config</h1>

<p align="center">My <a href="https://pi.dev">Pi</a> setup for working with a team of coding agents from one terminal.</p>
<p align="center"><a href="#install">Install</a> · <a href="docs/guide.md#keys">Shortcuts</a> · <a href="docs/guide.md">Full guide</a></p>

## One chat for the whole project

Start `pi` as usual. Pi workers run in the background and ask for permissions in the main session. `/agents` shows their activity. Claude Code, Codex and Antigravity still use [Rex](https://www.superlogical.com/rex/docs) tabs. Each worker can edit in a separate Git worktree. `/chat` brings their tasks, threads and direct messages together.

![Daylight project chat with a task list, active agents, and a thread showing the sun’s path over a lake](docs/images/chat.webp)

## Workers with a role

Pi starts workers by itself when a job splits up or a risky change needs a second look. Each one gets a profile, a short Markdown file that says how to do that kind of work:

| Profile | What it does |
|---|---|
| [`frontend`](agents/frontend.md), [`backend`](agents/backend.md) | Build the interface, or what runs behind it |
| [`debugger`](agents/debugger.md) | Reproduces a bug or measures what is slow, then makes the smallest fix |
| [`reviewer`](agents/reviewer.md) | Tries to prove a change wrong, its security included |
| [`tester`](agents/tester.md) | Uses the finished thing like a person would |
| [`scout`](agents/scout.md), [`researcher`](agents/researcher.md) | Find the answer in the code, or on the web |
| [`writer`](agents/writer.md), [`general`](agents/general.md) | Write what people read, or do what fits no other profile |

A profile can also choose the program, model and effort, and which skills its worker sees. To add one, put a file in [`agents/`](agents) and run `./install.sh`. [How profiles work](docs/guide.md#settings-this-config-reads)

When I want options, `/best-of 3 make the settings page easier to scan` has three workers try it separately. Pi compares the results, and I pick the one to merge.

## Pictures in the conversation

Pi can draw a diagram or chart in the middle of an answer, in the colors of my terminal. It sees the result too, so it can fix a label that overlaps. Agents can put a picture in a chat thread the same way, like the sun’s path in the screenshot above.

For something I want to draw myself, `/graph` opens a board in the browser. I sketch how I think a thing works, and Pi marks what is wrong.

## Try designs side by side

Pi puts the alternatives on one canvas. I can try each one and pin comments to individual controls. **Build this version** sends the exact design I chose back to the agent.

![Three sunset planner designs on the artifact canvas, with a review note pinned to the date picker](docs/images/canvas.webp)

## A dictionary across chats

In `/chat`, I can click *solar elevation* for a definition or choose **More** for a worked example. Pi saves both for next time. <kbd>Alt</kbd> + <kbd>W</kbd> opens the dictionary without losing my draft.

![The dictionary explaining solar elevation with a diagram of the angle between the sun and the horizon](docs/images/vocabulary.webp)

## Also in here

- **Permissions:** secrets such as `.env` files and SSH keys are blocked. A small model judges risky commands and asks me when it isn’t sure.
- **Vim keys:** they work in the prompt, and a reading cursor moves through the conversation so I can comment on a sentence.
- **Voice typing:** <kbd>Alt</kbd> + <kbd>V</kbd> writes what I say. Speech recognition runs on my machine.

The [full guide](docs/guide.md#extensions) lists every extension, including Tetris (`Alt+R`).

## Install

```sh
npm install -g @earendil-works/pi-coding-agent
git clone https://github.com/zenodea/pi-config.git
cd pi-config
./install.sh
pi
```

The installer links files into `~/.pi/agent`, including the agent profiles, and merges [my settings](settings.json), including my display name and model defaults. Only guest workers need Rex. Pictures need Chromium or Chrome and ImageMagick. Already using Pi? [Try it in a separate folder](docs/guide.md#install).

[Vim controls](docs/guide.md#editing-and-reading) · [Voice typing](docs/guide.md#voice-typing) · [Artifact gallery](docs/guide.md#artifacts) · [Tests](docs/guide.md#check-and-test)
