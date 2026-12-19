# Quiet Pi screens, Renux status updates and the next memory case

**19 December 2026.** The edited Pi welcome and `/chat` over a waiting agent both went quiet. The separate Renux sidebar candidate cut CPU use on repeated reports without changing the sampled labels or status indicators. A different experiment fixed a two-position memory test but missed another source in Pi chat: rounded box-drawing strokes. Neither Renux build was installed or published.

[Raw synthetic evidence, scripts, exact changes and offline checks](../benchmark/renux-quiet.zip) · [Standalone sidebar patch](renux-status.patch) · [Earlier idle investigation](renux-idle-rendering.md) · [Existing background-path fix](renux-backgrounds.md)

## Pi: remove the work, not the updates

An empty transcript now shows only `pi`, the version and the model. No rotating pizza and no 67 ms timer. A new draft or message dismisses the caption. [Welcome](../extensions/welcome.ts) reads this paint's transcript layout rather than the previous one, just as [the pinned prompt](../extensions/pinned-prompt.ts) does. A static overlay based on the previous layout sometimes stayed blank, missed a resize or obscured a new message until another unrelated paint. In Pi 1.10.0, `node_modules/@earendil-works/pi-tui/dist/tui-alt-screen.js:1463–1577` in the installed Pi package applies highlights and overlays **before** committing `currentLayout`.

[Chat](../extensions/chat.ts) tells [the working indicator](../extensions/working.ts), [live tool groups](../extensions/grouped.ts) and [browser status](../extensions/browser.ts) when it covers them. Their own timers stop. Model output, token accounting, tool completion, browser work, chat polling, peer typing and drafts continue. The SDK supports an empty indicator frame list; Pi 1.10.0's `dist/modes/interactive/interactive-mode.js:2005–2025` and the nested TUI's `dist/components/loader.js` stop the spinner timer. No global render interception or input delay.

Uncovering happens **before** Pi's `close()` callback, which can paint synchronously (`interactive-mode.js:2489–2532`). Initially the first exposed frame had old counts and no spinner. With the fix the first row-writing block contained the latest streamed text, spinner, 26 seconds and the new eight-token estimate, 1.42 ms after close in the fixture. Cleanup also checks which chat instance closed: two Alt+C presses in one input chunk must not let the first close restart animation under the second screen.

### Real Pi 1.10.0, six seconds per state

| State | Bytes before → after | Output blocks | Pi CPU time, ms |
| --- | ---: | ---: | ---: |
| Empty welcome | 1,449,877 → 0 | 89 → 0 | 641 → 3.4 |
| Chat over welcome | 1,958 → 0 | 89 → 0 | 820 → 2.8 |
| Chat over waiting agent | 1,782 → 0 | 81 → 0 | 204 → 2.9 |
| Waiting agent, visible | 44,469 → 43,920 | 81 → 80 | 91 → 98 |
| Completed conversation | 0 → 0 | 0 → 0 | 1.6 → 1.8 |

One synthetic 132×42 terminal run per side, Node 26.13.1, local mock provider. Bytes come from the terminal stream, not delivered display frames. The old welcome rewrote 3,373 rows; the two covered controls rewrote zero even **before** the change, but kept emitting cursor-only blocks. A visible wait still animates. Peer typing produced five real row updates in two seconds. The first extension paint and first paints after three resizes were centered. Pi itself emits a stock startup block before loading extensions.

**This was not a general typing speedup.** The first timing pass overlapped other tests. The separate ABBA BAAB repeat used four 60-key runs per build and condition, 43 ms between keys, measuring until the **whole draft** appeared in decoded terminal output. All 960 drafts arrived. Median of run medians / median of run p95s, in ms:

| Chat over | Before | After |
| --- | ---: | ---: |
| A waiting response | 1.770 / 2.815 | 2.060 / 3.220 |
| Active 12 ms model deltas | 2.055 / 3.005 | 2.045 / 2.565 |

Waiting was slightly slower; one candidate run peaked at 30.55 ms (others 2.62–5.09 ms). Active streaming still triggered a median 127.5 → 128 no-row blocks per two seconds. These are model-driven requests, not idle animations. Suppressing all rendering would risk stale content or lost chat updates. The first exposed transcript was current on all eight streaming closes. No compositor or physical-display latency was measured.

## Renux: refresh only what changed

On [the merged release](https://github.com/zenodea/renux/blob/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1/src/rex/server.zig#L620-L668), a program-status event could notify listeners before the authoritative reply, then notify again with identical data. [Normal sidebar refresh](https://github.com/zenodea/renux/blob/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1/src/app/app.zig#L2999-L3032) visited and queued every row. The [candidate](renux-status.patch) still reads every report. It compares the reply with the current state, including app, kind, task, message, progress and removal, preserving initial reads and real changes. Only the affected host/window tiles redraw. The agent-only list keeps its own rebuild logic. Live titles can arrive after control events or already be present in a parked tab; both cases now have explicit label refreshes rather than depending on the next unrelated notification.

| Reports/s across 12 hidden writers | Identical, CPU | New message, CPU | Working ↔ done, CPU | Identical, XDamage events |
| --- | ---: | ---: | ---: | ---: |
| 12 | 3.75% → 0.38% | 4.12% → 1.00% | 4.00% → 1.25% | 192 → 0 |
| 120 | 12.50% → 3.25% | 12.00% → 6.75% | 12.87% → 7.50% | 481 → 0 |

One 13-tab private Rex/Xvfb/Cairo client per build, stock first, mirrored four-second phases pooled to eight seconds per cell. CPU is Renux only, as a fraction of one core; XDamage reports changed window regions, not presented frames. Quiet was 0% for both. Ignored packets at 12/120 per second cost 0.25/1.50% before and 0.13/1.25% after. Timed status events verified: 3,168 per build. All 17 paired synthetic UI crops matched, including message A→B→A, status dots, and a separate 13-title sequence with a stable neighbor. Both builds showed the same few residual pixels above short titles. No forced socket reordering, native Wayland or live notification test. Pi's own `dist/modes/interactive/program-status-reporter.js:94–100` already deduplicates identical reports, so these rates are stress controls, not a real usage estimate.

## Memory: two different paths still matter

The [existing cache](https://github.com/zenodea/renux/blob/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1/src/terminal/termview.zig#L643-L676) keeps the previous grid's background geometry. When A alternates with B, A is gone by the time it returns. GTK 4.22.4 keys both [fill masks](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedfill.c#L71-L100) and [stroke masks](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedstroke.c#L74-L104) on path identity as well as rendering parameters. Recreating equal paths can allocate new space in [1024² cache textures](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucache.c#L22-L33).

**Artificial control:** one 95×33 alternate-screen pane, no scrollback growth, four colors, 50 updates per four-second interval. Changing only the starting column between 10 and 11 added 47.535 MiB of anonymous memory over seven warm motion intervals. Four stationary intervals added 0.004 MiB and four quiet intervals added zero. Cairo stayed flat. GL with a texture observer went from 1 to 13 live atlas-size textures. A separate experiment keeping unmatched paths for one extra grid (up to 48 path references) stayed at one and added 0.000 MiB. The payloads and settled GL crop hashes matched.

**Actual Pi with synthetic channels:** 300 Down/Up changes in `/chat` reproduced growth without an animated welcome. The release went from 1 to 4 textures (+10.76 MiB anonymous). The two-generation experiment still went from 1 to 3 (+6.39 MiB). Rebuilding text rows also constructs new [rounded box-drawing paths](https://github.com/zenodea/renux/blob/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1/src/terminal/termview.zig#L3492-L3496). Process-local diagnostic hooks then reused equal path objects, preserving current color and stroke style:

| Diagnostic reuse in the release | Observed uploads during 300 changes | Live textures | Anonymous change |
| --- | ---: | ---: | ---: |
| Fill paths only | 300 at 220×30 | 1 → 3 | +7.91 MiB |
| Stroke paths only | 300 at 169×22 | 1 → 2 | +3.05 MiB |
| Both | None observed | 1 → 1 | −0.26 MiB |

All checked channel crops alternated as expected. Separate controls omitting strokes or replacing fills with rectangles left the other upload signature intact. These are **diagnostics, not a deployable fix**. The hooks use small process-wide tables, not ownership scoped to each pane. A real fix needs bounded reuse for both kinds of path, older-GTK support, and visual checks across corners, fonts, zoom, scroll and teardown. A longer sequence could still miss. No settings or global cache timeout changed.

All GL results include the software renderer (Mesa llvmpipe), not a physical GPU. A texture name is not a residency counter. Anonymous memory can include allocator and renderer state. These short, fixed-history experiments identify reproducible sources, not the cause or magnitude of a particular live session's RAM use. RSS can fall when pages move to swap. Do not add graphics residency to RSS.

## Validation and scope

The scoped Pi patch against `92c8e2e` passed type checking and **137/137 tests**. In the concurrent checkout the type check also passed; 171/173 tests passed. The same two failures (child tool availability in `test/artifact.test.mjs` and `test/subagent.test.mjs`) reproduced with just these changes removed, 167/169. The unrelated work is untouched. Renux `ff8ba92` plus the sidebar patch: **179 passed, six integration fixtures skipped, zero failed**. The four reviewed Zig files matched those in the build tree. The two-generation diagnostic was built separately from the unmodified parent, not layered on the sidebar candidate. See the archive for hashes, probe details, raw measurements and validation commands.
