# Typing latency in Pi and /chat · 17 Dec 2026

**Typing slowed down as the conversation grew, even with no model running and no Rex or Renux in the loop.** With 720 past tool calls, reusing finished output cut the median time to redraw a key from 16.2 to 5.0 ms. In `/chat` with 2,000 posts, it went from 20.2 to 5.3 ms. These are local measurements, not time to an answer.

## What was on the keyboard path

- [Pi 1.10.0 dispatches a key and requests an immediate render](https://unpkg.com/@earendil-works/pi-tui@1.10.0/dist/tui.js) (`handleTerminalInput`, `requestImmediateRender`), ahead of the normal 16 ms render timer. [Fullscreen `doRender`](https://unpkg.com/@earendil-works/pi-tui@1.10.0/dist/tui-alt-screen.js) lays out changed content **before** compositing overlays. So the conversation behind [the full-screen chat](../extensions/chat.ts#L407) still costs time. Changing model effort, polling or the [timeout for incomplete input sequences](https://unpkg.com/@earendil-works/pi-tui@1.10.0/dist/stdin-buffer.js) doesn't address this work.
- In a Node CPU profile of the long idle fixture, about 53% of non-idle samples included [the tool tree renderer](../extensions/grouped.ts#L223). It reconstructed old calls and formatted their output for every letter. Finished groups now reuse lines and click targets until membership, a member's state, thinking visibility, width or theme changes. Live groups still redraw. [Pi's edit result](https://unpkg.com/@earendil-works/pi-coding-agent@1.10.0/dist/core/tools/renderers/edit.js) can change the call itself, so both components are built before either is drawn. [Regression tests](../test/grouped.test.mjs).
- With that cost removed, [user](../extensions/user-message.ts) and [assistant](../extensions/thinking.ts) names and timestamps still got formatted and truncated every frame. [Each header now reuses its last width](../extensions/lib/message-body.ts#L22), following [Pi's rendering and invalidation contract](https://unpkg.com/@earendil-works/pi-coding-agent@1.10.0/docs/tui.md).
- In `/chat`, a separate profile with 4,000 posts showed [the sidebar](../extensions/lib/chat-screen.ts#L289) walking old posts to recompute unread counts on every draft change. It now reuses channel posts, counts and the latest read boundary until a chat refresh or read mark changes them. [Tests cover new arrivals, opening channels and reading replies](../test/chat-sidebar.test.mjs).

## Key sent → updated draft in terminal output

Milliseconds, **median / 95th percentile**. Each cell takes the median of the corresponding figures from three runs of 60 keys, reversing before/after order in the middle run. A key was sent 43 ms after observing the previous draft. The two versions differed only in the five extension files above.

| Synthetic history and input | Before | After |
| --- | ---: | ---: |
| Editor, 40 tools | 2.21 / 2.84 | 1.36 / 1.98 |
| Editor, 720 tools | 16.20 / 19.73 | 4.97 / 6.51 |
| Editor, 720 tools, streaming | 15.68 / 20.75 | 6.19 / 8.62 |
| `/chat`, 720 tools + 2,000 posts | 20.21 / 22.39 | 5.25 / 6.73 |
| `/chat`, same history, streaming behind it | 18.43 / 26.62 | 9.23 / 11.24 |
| Editor, 160 tools expanded with Ctrl+O | 18.77 / 26.76 | 2.20 / 3.12 |

[Run the benchmark](../benchmark/typing.py) from the repo with Python 3.11+ on Linux and `pi` on PATH. Tested with Pi 1.10.0, Node 26.13.1 and a 132×42 fullscreen pseudo-terminal. Each run starts a fresh home and synthetic session with four tool calls per turn. `--stream` uses a loopback-only fake model sending text about every 12 ms. No real prompts, API credentials or provider requests are needed.

```sh
python3 benchmark/typing.py --turns 10
python3 benchmark/typing.py --turns 180
python3 benchmark/typing.py --turns 180 --stream
python3 benchmark/typing.py --turns 180 --chat 2000
python3 benchmark/typing.py --turns 180 --chat 2000 --stream
python3 benchmark/typing.py --turns 40 --expand
```

## Does the Pi improvement show up in a clean Renux window?

Yes. In a separate test with **installed Renux 0.1.0 unchanged**, the key-to-letter times below include Rex forwarding and painting on a private virtual display. Milliseconds, median / 95th percentile, one run per version:

| Idle, 720 past tools | Before | After |
| --- | ---: | ---: |
| Editor | 21.21 / 25.45 | 9.75 / 13.13 |
| `/chat`, 2,000 posts | 23.88 / 27.37 | 8.57 / 10.06 |

Method: private Rex server and socket, fresh home, Xvfb with Cairo, no host desktop or network. Inject 54 alternating `x`/`m` keys with XTest. Exclude four warmups, poll the input row with XGetImage about every 0.5 ms and check the first change against the settled letter 37 ms later. Raw echo measured 1.77 / 2.32 ms and empty Pi without extensions 2.61 / 4.97 ms. These are warmed-up results, **not** physical display timings. The first key on the controls took about 21 ms.

[Renux's input path](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/terminal/termview.zig#L1622-L1661) and [Rex writer](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/rex/ws.zig#L186-L195) show no general typing delay. The [grid still needs painting](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/terminal/term.zig#L561-L672). The checkout isn't the exact installed build. Don't subtract the two tables to estimate terminal overhead: different input paths, display sizes and schedules. These runs didn't measure Wayland, display refresh or concurrent worker load.

## Why Renux can still feel choppy

**Reproduced with no Pi running.** A fresh pane is still part of a GTK window. It shares a frame clock with the cursor effect and the other visible panes. A frame for either can start just before the typed letter comes back, leaving that letter waiting for the next frame. The [GTK 4.22.4 scheduler](https://github.com/GNOME/gtk/blob/4.22.4/gdk/gdkframeclockidle.c) applies a minimum interval when not synchronized to a real display. Disabling that pacing **only as a diagnostic** in the virtual environment cut the busy-pane 95th percentile from 18.66 to 2.92 ms. The patch below keeps normal pacing.

**The first changed pixel can be the wrong measure.** The [Renux cursor smear](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/data/shaders/cursor-smear.glsl) can paint over a new letter. The [Ghostty cursor effect in these dotfiles](https://github.com/zenodea/dotfiles/blob/main/apps/general/ghostty/templates/shaders/cursor_warp.glsl) skips moves shorter than one cursor height. That's ordinarily a single character.

On the same `/chat` fixture, type 32 alternating letters 85 ms apart after four warmups. Compare the center of each new cell with the finished text, excluding the cursor edges. These are medians from one isolated Xvfb / software OpenGL run per setting, **not** GPU timings:

| Cursor effect | First change | Letter center settled |
| --- | ---: | ---: |
| Smear, opacity 1, 200 ms, Min jump 0 | 12 ms | 104 ms |
| Same, Min jump 1 | 24 ms | 24 ms |
| No cursor shader | 14 ms | 14 ms |

Min jump 1 removed the visible overlap in the test, but **did not resolve the reported choppiness**. It changes what the shader paints, not when [Renux requests animation frames](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/terminal/shader.zig#L123-L128). The [cursor layer](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/ui/cursor_layer.zig#L42-L69) can still request frames for 1.5 seconds after movement.

A [blur region set by Renux](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/app/app.zig#L5584-L5615) can also trigger [whole-window damage in Hyprland 0.57.2](https://github.com/hyprwm/Hyprland/blob/11cbc6c577b84ffb1edf4df3fc5b6128c3ae6947/src/protocols/BackgroundEffect.cpp#L36-L57). That is **not an established cause** of the reported problem. The delays below can occur without blur or Hyprland.

The clean-config Ghostty 1.4.0 versus Renux comparison on the same 95×33 virtual grid couldn't establish a desktop ranking: Ghostty fell back to CPU presentation and the X server didn't run Hyprland. It didn't reproduce the reported Ghostty advantage. Four warmups, 40 keys spaced 56–86 ms and 14 keys after 650–1,192 ms pauses showed no consistent long first-key delay in warmed-up Renux.

## Renux code changes tested separately

[Standalone patch for Renux `c7e5413`](renux-typing.patch). The patched release was installed at `~/.local/bin/renux` on 17 Dec 2026. The source checkout is unchanged, so a later install from that checkout would overwrite the fix. These numbers compare builds from the same source snapshot, with the same Pi code, settings and virtual display within each row. Zig 0.17.1, `ReleaseFast -Ddev`, private Rex, XTest to verified letter pixels. Milliseconds, **median / 95th percentile**:

| Workload | Unpatched | Patched |
| --- | ---: | ---: |
| One plain echo pane, visible moving cursor, no Pi | 11.34 / 21.56 | 4.75 / 5.36 |
| `/chat`, 720 tools + 2,000 posts, same cursor | 21.21 / 30.55 | 14.11 / 17.68 |
| Echo pane, three other visible panes quiet | 1.81 / 2.50 | 1.84 / 2.45 |
| Same, three other panes updating at 20 Hz each | 9.52 / 18.77 | 3.38 / 4.56 |

- **Cursor:** Xvfb + software OpenGL; opacity 1, duration 200 ms, Min jump 1. Compare settled letter centers at 85 ms/key, 32 keys for echo and 64 across two runs for `/chat`, excluding four warmups each. The patch skips work when the bundled effect would draw nothing and tracks skipped moves so a later jump starts at the right place. Edited and custom shaders keep their existing behavior. XDamage counted 88 extra screen updates in the 1.9 s after typing stopped before the patch, none after. This is different from changing the slider.
- **Pane scheduling:** Xvfb + Cairo; stationary hidden cursor, no shaders. Each run checks each alternating `x`/`m` glyph, first quiet, then streaming synthetic ANSI output in other panes, then quiet again. Two runs in opposite build order, 144 keys per condition per build, 55–86 ms apart. With three writers the program received keys in 0.60 vs 0.61 ms median. Keys taking ≥10 ms to appear fell from **64/144 to 6/144**, not zero. In an installed-build control three *hidden* writers stayed at 1.92 / 2.52 ms. [Rex output](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/rex/stream.zig#L299-L347) still gets parsed immediately. Only nonfocused painting is grouped with the next foreground update during fast typing. The tradeoff is up to 80 ms of extra waiting before requesting a background paint, plus normal GTK scheduling. When the focused program deliberately echoed nothing, a 20 Hz neighbor still painted 40 times in four seconds. Input modes and paste warnings update without waiting for paint.
- **Grid:** [Ghostty's changed-row iterator](https://github.com/ghostty-org/ghostty/blob/e95bed63330cc921f3cf2fe3d14e024396b09d43/include/ghostty/vt/render.h#L1319-L1342) replaces a full copy of every cell. One dense 240×70 pane took roughly 530 → 2 µs per one-row edit in a 250-iteration render-state test. This is only the copy step, not the whole frame. An additional 3,000-step test compared cells, multi-codepoint characters and line wraps against forced full copies through scrolling, resizing, selections, alternate screens and synchronized output. No mismatch.

**Slower, irregular typing still has outliers.** With a wider 35–165 ms interval and three visible writers, 72 keys measured 8.33 / 18.87 → 4.26 / 17.90 ms. The median improved but the slow end barely changed: the scheduling change favors sustained typing, not the first key after a pause. These are **not physical display measurements**. A fresh pane can still miss a frame, and the patch does not attempt to bypass the compositor. [Background terminals](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/rex/server.zig#L1080-L1110) can also reconnect and [status events](https://github.com/zenodea/renux/blob/c7e5413187c50c58e0e26e093995e89d3b8d2d75/src/app/app.zig#L1716-L1734) can refresh the sidebar. Neither was shown to cause ordinary typing stalls here, so the patch leaves them alone.

The patch applies cleanly to the five files it targets. A fresh disposable copy built in `ReleaseFast` without the development hooks. The unit binary ran in an isolated environment: 159 passed, six integration tests skipped, no failures. To check compatibility without changing the Renux working tree, run from this Pi configuration directory:

```sh
git -C ~/Documents/renux apply --check "$PWD/notes/renux-typing.patch"
```
