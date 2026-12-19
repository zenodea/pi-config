# Renux: stop rebuilding the same chat highlights and rounded corners

**19 December 2026 — built and tested, not installed.** The new release candidate eliminated both recurring graphics uploads in the two- and three-channel Pi fixtures. It did not bound GTK memory for arbitrary drawings. [Standalone patch](renux-path-cache.patch) · [Raw measurements, reproduction scripts and checks](../benchmark/renux-path-cache.zip) · [Diagnostic investigation](renux-quiet.md)

## What changed

[PR #46](https://github.com/zenodea/renux/pull/46) reused [background shapes from the last grid](https://github.com/zenodea/renux/blob/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1/src/terminal/termview.zig#L643-L676). A moving highlight went A → B → A; the first A was already gone when it returned. Rebuilt text rows independently allocated [paths for rounded box characters](https://github.com/zenodea/renux/blob/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1/src/terminal/termview.zig#L3492-L3496). GTK 4.22.4 uses the path object's identity in its [fill](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedfill.c#L71-L100) and [stroke](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedstroke.c#L74-L104) cache keys. Equal geometry in new objects could keep allocating space in [1024² graphics textures](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucache.c#L22-L33).

The patch changes **only `src/terminal/termview.zig`**. Each pane remembers up to 24 background paths and 24 rounded strokes independently. Hits move to the front. Complete geometry, including pixel snapping, must match via [GSK path equality](https://docs.gtk.org/gsk4/method.Path.equal.html); color and stroke style always come from the current draw. Older GTK without that optional function keeps drawing uncached. Full-grid backgrounds, not partial scrolling edges, populate the background cache. Beyond the current grid, retained backgrounds get a combined budget of 256 rectangular runs so a pane doesn't retain a series of dense checkerboards. Entries release their references on eviction, row reset and destruction.

Independent review caught a regression in the first build: at capacity, a new first color could evict the next matching shape, which evicted the next one. The final version matches **all** colors before inserting misses. The 24-color pressure check now preserves 23/23 stable shapes on each transition. No global cache setting, scrolling rule, rounded selection or visual effect changed.

## Real Pi, synthetic channel navigation

Each row is a separate release-to-candidate comparison of **300 moves** in Pi 1.10.0, between two or three seeded channels. Values are Renux anonymous memory changes from the first quiet endpoint to the last, not total memory. The GL observer only counts texture events and upload dimensions. Bare controls run without it. No path substitution in any application run.

| Channels | Installed build | Candidate | Observed uploads before → after |
| --- | ---: | ---: | ---: |
| Two, observed | +12.828 MiB | +0.000 MiB | 600 → 0 |
| Two, bare | +12.270 MiB | +0.000 MiB | Not instrumented |
| Three, observed | +12.824 MiB | +0.180 MiB | 600 → 0 |
| Three, bare | +12.824 MiB | +0.211 MiB | Not instrumented |

In both observed controls the old release created three additional 1024² textures, going from one to four. Each move produced one 169×22 and one 220×30 subimage upload into these textures. The new build stayed at one texture with neither upload pattern. Across the eight runs **2,400 moves and 1,600 quiet samples** matched the expected channel's terminal state and image crop. No retries or swap increases. The three-channel candidate's small memory change remains unattributed.

## Where the savings stop

Four background colors, each covering two separated stripes in an alternate-screen terminal. Only the starting column changes. Each position consumes four distinct path slots. Three 48-update intervals per position count; warm-up, stationary and quiet intervals excluded from these sums. Observed and unobserved clients were separate runs.

| Motion | Paths | Bare anonymous change, old → new | Observed live textures, old / new |
| --- | ---: | ---: | ---: |
| 2, 3, 4 and 6 positions | 8–24 | +87.99 → +0.51 MiB | 1→22 / 1→1 |
| 7 and 48 positions | 28–192 | +41.10 → +37.22 MiB | 22→32 / 1→10 |

The latter sequence exceeds capacity. Renux's references are bounded; GTK can still retain masks for displaced or novel paths. A separate test cycling through 25 different corner positions found zero hits in 200 calls, versus 196/200 at four positions. Even on a miss, rendering remains correct. The change targets recurring drawings, not arbitrary high-churn output, scrollback or every source of memory growth.

## Rendering, cost and verification

- **120/120 direct paired captures matched**: 30 settled states in Cairo 1× rounded and square, software GL 1×, and Cairo 2×. Included each of `╭╮╰╯`, 1,020-stroke grids, recoloring, moving rows, 2,790 colors, drag selections, scrolling and resizing. Both 2× binaries showed the same four-pixel within-build difference on return from scrolling. No cross-build discrepancy. Separately, 30/30 paired captures matched with the optional symbol lookup deliberately disabled on GTK 4.22.4. This was not a real older-GTK run.
- **179 Renux tests passed, six integration fixtures skipped, none failed.** Ten independent GTK checks passed, including a 50,000-operation replacement model, 100 randomized raster comparisons, simultaneous full-grid changes, snapshot lifetime after cache teardown, and the 256/257-run boundary.
- CPU tradeoff: scanning a full cache can cost more than constructing a single fresh stroke in isolation. In the full Cairo client, average CPU ms per 52 updates across two runs each: plain text 102.38 → 100.99, four recurring corners per row 128.13 → 125.89, 60 corners per row 422.86 → 421.38, dense alternating backgrounds 82.93 → 83.51. All four trials showed 52 sampled changes per measured mode. No meaningful speedup claim.
- Linux, Xvfb, GTK 4.22.4, Mesa llvmpipe; no native Wayland or hardware GPU measurement. Texture names are not physical RAM measurements. The observed changes include software-renderer memory. These are controlled reproductions, not an attribution of a live session's memory or a promise about long-term use.

The exact `ReleaseFast` candidate is `ebf92ae17331d0fb259adc5d1e81921b37158b8f95d2d2726a19f704061d9e8b`. The base is [ff8ba92](https://github.com/zenodea/renux/tree/ff8ba92a6e1776c1618ef6e0ad892007c9dc53f1); the measured stock build is `8758de87…`. A fresh application of the patch matched the compiled source tree. The [separate sidebar patch](renux-status.patch) applies before or after this one with identical resulting source; the combined build was not the one measured here.
