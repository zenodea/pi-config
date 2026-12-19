# Renux: reuse unchanged background paths

2026-12-18 · [Patch](renux-backgrounds.patch) against [ab5cc8a](https://github.com/zenodea/renux/commit/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e) · [Reproduction archive](../benchmark/renux-backgrounds.zip) · [Original diagnosis](renux-graphics-retention.md)

**This is the actual patched Renux executable, not the earlier diagnostic that substituted paths.** In a synthetic alternate-screen workload drawing the same ten small colored backgrounds while updating text, the stock client accumulated 32 extra atlas-sized textures. The patched client accumulated none. The 24-hour GTK cache policy, drawing effects, history, and application settings are unchanged.

## Scope and tradeoffs

One file, `src/terminal/termview.zig`. [Renux assembles a path per background group](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/terminal/termview.zig#L3550-L3627); [GTK's GPU fill cache keys on path object identity](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedfill.c#L71-L100). Each pane now keeps up to 24 paths from its last main grid draw. If the new geometry matches, it discards the new path and reuses the previous object, always using the current color. Each old path can be claimed only once. Leftovers are released, including on an empty grid, when rows are dropped or when the view is destroyed. The scrolling edge rows do not overwrite the main cache. Existing overflow handling, selection corner details and clipped image drawing stay as they were.

[`gsk_path_equal`](https://docs.gtk.org/gsk4/method.Path.equal.html) compares path structure and is new in GTK 4.22. The client resolves it dynamically when creating the pane, so a missing symbol keeps the earlier uncached behavior rather than creating a hard GTK 4.22 dependency. The Linux release has no undefined `gsk_path_equal` import. The comparison still builds fresh paths and may compare up to 24 old paths per group; complex, continuously changing geometry can still miss. This is not a global GPU memory cap.

## Release comparison

Zig 0.17.1 ReleaseFast, GTK 4.22.4, private Rex and Xvfb, Mesa llvmpipe OpenGL. Same 95×33 terminal, payloads, and image-region hashes. Each of the five phases sent 120 updates at 30/s. Memory growth compares the first and last foreground-only endpoints. CPU covers the three background phases (~13.4 s including settling), not input latency. The observer counts GL texture names, never changes GTK paths. Additional trials omit it.

| Ten-color trial | Stock RSS growth | Patched RSS growth | Stock / patched CPU |
|---|---:|---:|---:|
| GL texture observer | +128.7 MiB | +1.9 MiB | 1,100 / 720 ms |
| Observer, CPU sets reversed | +129.0 MiB | +1.4 MiB | 1,180 / 590 ms |
| No observer | +127.9 MiB | +2.5 MiB | 1,170 / 1,030 ms |
| No observer, CPU sets reversed | +128.9 MiB | +1.4 MiB | 1,460 / 670 ms |

In both observed ten-color runs the stock count was 1 → 11 → 22 → 33 → 33 versus 1 throughout with the patch. A smaller test varied one background, including adjacent rows, a gap and an oversized stripe. The stock client grew by 16.1 MiB and reached five textures; the patched client ended 0.4 MiB below its first endpoint and stayed at one texture. See `measure/results.txt` for all trials. The first uninstrumented patched run showed 116 rather than 121 polling differences in one phase. These are sampled changes including the initial read, not a count of presented frames. CPU varies; do not extrapolate these figures to an entire session, real GPU allocations, display latency, or a particular desktop.

## Correctness and limits

- 178 unit tests passed, 6 external integrations skipped, 0 failed. The new regression exercises position, radius, reordered groups, non-tail removal, stale entries and the lifetime of transferred paths. Independent code review found no blocker.
- All **84/84** paired settled terminal-region hashes matched (21 states × Cairo 1× rounded/square, GL requested 1× rounded, Cairo 2× rounded). Includes in-place recolor, clear, reverse video, 2,790 background colors beyond the grouping limit, five drag-selection states, scrolling and three resizes. At 2×, both versions had the same four-pixel difference between their own pre-scroll and post-scroll frames; no difference between versions.
- No live desktop profiling or installation. No test of native Wayland, older GTK, macOS, fractional scaling or every animation frame. The results support stable background reuse, not a claim that all graphics growth or typing jitter is fixed.
