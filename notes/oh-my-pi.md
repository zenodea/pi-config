# Oh My Pi vs our Pi setup

**Keep our setup. Use editor-style lookups on demand, not a language server per worker.** [Oh My Pi v19.7.1](https://github.com/can1357/oh-my-pi/tree/v19.7.1) is a fork, not a Pi extension. Two users describe choosing it to avoid [maintaining plugins](https://news.ycombinator.com/item?id=48848780) and [rebuilding a setup as tools change](https://news.ycombinator.com/item?id=49929305). Those are reasons to use it, not a measure of how many people do.

## A difference we can measure here

A whole-word search for `label` across `extensions/**/*.ts` found **153 matches in 27 files**. Asking TypeScript’s `findRenameLocations` about [the chat `label` function](../extensions/lib/chat-act.ts#L534) identified **four edits in three files**: its definition, [an import and a call](../extensions/chat.ts#L36), and [an aliased import](../extensions/grouped.ts#L31). The unrelated `label: "Chat"` property and uses of the local name `chatLabel` stay untouched.

I ran that query through the TypeScript library already in this repo, without changing code. OMP exposes [rename previews, references, definitions and error checks](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/prompts/tools/lsp.md) directly when a compatible language server is available. [By default](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/lsp/settings.ts) it checks after `write`, not every `edit`. This demonstrates the value of the tool, not a speed comparison between agents.

### How much does it cost here?

I started this repo’s `node_modules/typescript/lib/tsserver.js` (TypeScript 5.9.3) three times with automatic type acquisition disabled. Each fresh process opened `extensions/lib/chat-act.ts`, received the same read-only `rename` query twice, then exited. The first lookup, including startup, took **2.80–3.28 seconds**. Repeating it took **9–11 ms**. Linux reported **807–814 MiB** of resident memory for the server two seconds later (`/proc/<pid>/status`). All runs returned the same four locations. This measures the TypeScript server on this checkout, not OMP, Pi or the protocol itself.

The tradeoff is speed on repeated lookups versus idle memory. This repo already has TypeScript; use a short-lived process for occasional cross-file refactors, with no new always-loaded Pi tool. Consider keeping a server warm only if repeated startups are a measured problem.

A syntax-only scan with TypeScript’s `createSourceFile` found two calls spelled `label(args)`: [chat](../extensions/chat.ts#L375) and [artifacts](../extensions/artifact/index.ts#L792). They call different functions. Syntax knows these are calls, not `label: "Chat"` properties, but only resolving the names tells us which function each calls.

## Other differences

- **Code changes:** [Structural editing](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/prompts/tools/ast-edit.md) can preview replacing `console.log(...)` calls across files without rewriting examples inside strings. Optional [hashline edits](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/edit/hashline-compact.md) refer to a file snapshot and a range instead of repeating [the old text as Pi does](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/tools/edit.ts). The [OMP default](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/edit/settings.ts) is `sloppy`, not hashline. The [author’s benchmark](https://stencil.so/blog/the-harness-problem) compared edit formats, not current OMP against this configuration.
- **Debugging:** OMP can [set breakpoints, step and inspect state](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/prompts/tools/debug.md) through a compatible debugger. Our [debugger profile](../agents/debugger.md) gives a worker instructions, not a debugger connection.
- **Long tasks:** OMP offers [persistent Python and Bun sessions, a second model that reviews each turn, project memory and live session sharing](https://github.com/can1357/oh-my-pi/blob/v19.7.1/README.md). Its [workers can return results in a specified format](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/prompts/tools/task.md). These are available features, not all enabled by default.

## What we already have

[Our extensions](../docs/guide.md#extensions) already coordinate Pi, Claude Code, Codex and Antigravity in Rex, with shared project chat, tasks, separate checkouts, `/best-of`, web search and browser control. [Our canvas](../docs/guide.md#artifacts) supports reviewing designs and handing the chosen version back to a worker. Installed Pi 1.10.0 also [supports MCP](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/mcp.md); `pi mcp list` showed no servers configured here.

## Time-traveling stream rules (TTSR)

**OMP can stop a proposed edit and ask the model to try again. It doesn’t undo work.** For example, a [project rule](https://github.com/can1357/oh-my-pi/blob/v19.7.1/site/src/routes/docs/pages/ttsr.mdx#L166-L179) in `.omp/rules/no-cast.md`:

```md
---
scope: "tool:edit(*.ts), tool:write(*.ts)"
astCondition: ["$VALUE as any"]
---
Narrow the type instead of casting to `any`.
```

This checks [proposed TypeScript code before execution](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/session/ttsr-coordinator.ts#L236-L251), not untouched code, Markdown examples or a reply discussing `as any`.

A regex `condition` can match [streaming replies and tool arguments](https://github.com/can1357/oh-my-pi/blob/v19.7.1/docs/ttsr-injection-lifecycle.md#L99-L117) by default, not tool results. `thinking` is opt-in. [`agents: main`](https://github.com/can1357/oh-my-pi/blob/v19.7.1/site/src/routes/docs/pages/ttsr.mdx#L195-L207) excludes workers. `scope` selects streams or tool names; [path globs](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/session/ttsr-outputs.ts#L203-L229) need a tool-supplied path, not a filename mentioned in prose. `edit` and `write` expose new code rather than raw arguments. A [judged `question`](https://github.com/can1357/oh-my-pi/blob/v19.7.1/site/src/routes/docs/pages/ttsr.mdx#L145-L164) costs a model call when enabled and only warns afterward.

On an interrupt, [OMP aborts the response](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/session/ttsr-coordinator.ts#L798-L918), drops that turn from model context unless `contextMode: keep`, injects the rule body and requests a new response. Broad matches can waste a generation. [`interruptMode`](https://github.com/can1357/oh-my-pi/blob/v19.7.1/packages/coding-agent/src/export/ttsr.ts#L831-L846) defaults to `always`; `tool-only` and `prose-only` let the other stream finish before reminding. [Built-ins use `never`](https://github.com/can1357/oh-my-pi/blob/v19.7.1/site/src/routes/docs/pages/ttsr.mdx#L209-L211): the tool runs.

[Rules fire once per session by default](https://github.com/can1357/oh-my-pi/blob/v19.7.1/docs/ttsr-injection-lifecycle.md#L202-L228), even across `/clear`, compaction and [resume](https://github.com/can1357/oh-my-pi/blob/v19.7.1/docs/ttsr-injection-lifecycle.md#L257-L275). `/new` resets them. `after-gap` re-arms after a configurable number of completed turns. Even `repeatMode: always` exempts the rule’s own retry. This is coaching, not access control.

**What to borrow for Pi:** Our [guard](../extensions/guard.ts#L214) already uses Pi’s [blocking `tool_call` event](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md#tool-call-events). A narrowly scoped check could inspect a proposed edit, block it before execution and return a correction only on a match. This would not stop a long response mid-generation. Pi’s [stream event](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md#provider_stream_event) is notification-only; aborting, keeping the right messages and arranging a retry would be separate work.

## Can we ship ast-grep with Pi?

**Implementation update:** We tried the small native binding first, then replaced it with the [verified CLI](../vendor/ast-grep-cli/README.md) for all 29 languages. [Measured results and tradeoffs](../benchmark/README.md) supersede the initial recommendation below.

**Yes. For a guard that checks every proposed edit, bundle the [Node loader](https://registry.npmjs.org/@ast-grep/napi/0.51.4) and matching native addon.** Load it on the first check to avoid starting a process per edit. Both the [Node binding](https://github.com/ast-grep/ast-grep/blob/0.51.4/crates/napi/types/lang.d.ts) and [standalone CLI](https://ast-grep.github.io/reference/languages.html) include JavaScript, TypeScript and TSX. Users need no separate install or custom parser.

I measured the official 0.51.4 Linux x64 glibc npm archives: [addon](https://registry.npmjs.org/@ast-grep/napi-linux-x64-gnu/0.51.4) **2.31 MiB** compressed (8.39 MiB `.node` file), [CLI](https://registry.npmjs.org/@ast-grep/cli-linux-x64-gnu/0.51.4) **8.84 MiB** compressed (55.49 MiB `ast-grep` executable). Prefer the CLI for occasional [repository searches](https://ast-grep.github.io/reference/cli/run.html) across more languages.

Pin and verify each build before committing it. Ship one per supported OS, CPU and Linux libc (glibc or musl). Preserve the [ast-grep](https://github.com/ast-grep/ast-grep/blob/0.51.4/LICENSE) and [binding](https://github.com/ast-grep/ast-grep/blob/0.51.4/crates/napi/LICENSE) MIT notices and check bundled dependencies’ redistribution terms.
