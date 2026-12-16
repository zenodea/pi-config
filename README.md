<h1 align="center"><img src="docs/images/slice.png" width="36" alt=""> pi-config</h1>

<p align="center">My <a href="https://pi.dev">Pi</a> setup for working with a team of coding agents from one terminal.</p>
<p align="center"><a href="#install">Install</a> · <a href="docs/guide.md#keys">Shortcuts</a> · <a href="docs/guide.md">Full guide</a></p>

## One chat for the whole project

I run Pi and Claude Code side by side in [Rex](https://www.superlogical.com/rex/docs). Each agent gets a tab and can edit in a separate Git worktree. `/chat` brings their tasks, threads and direct messages together.

![Daylight project chat with a task list, active agents, and a thread showing the sun’s path over a lake](docs/images/chat.webp)

## Try designs side by side

Pi puts the alternatives on one canvas. I can try each one and pin comments to individual controls. **Build this version** sends the exact design I chose back to the agent.

![Three sunset planner designs on the artifact canvas, with a review note pinned to the date picker](docs/images/canvas.webp)

## A dictionary across chats

In `/chat`, I can click *solar elevation* for a definition or choose **More** for a worked example. Pi saves both for next time. <kbd>Alt</kbd> + <kbd>W</kbd> opens the dictionary without losing my draft.

![The dictionary explaining solar elevation with a diagram of the angle between the sun and the horizon](docs/images/vocabulary.webp)

## Install

```sh
npm install -g @earendil-works/pi-coding-agent
git clone https://github.com/zenodea/pi-config.git
cd pi-config
./install.sh
pi
```

The installer links files into `~/.pi/agent` and merges [my settings](settings.json), including my display name and model defaults. Already using Pi? [Try it in a separate folder](docs/guide.md#install).

[Vim controls](docs/guide.md#editing-and-reading) · [Voice typing](docs/guide.md#voice-typing) · [Artifact gallery](docs/guide.md#artifacts) · [Tests](docs/guide.md#check-and-test)
