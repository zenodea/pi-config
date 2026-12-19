# Repeated terminal backgrounds can accumulate GTK graphics resources

2026-12-18 · Renux [ab5cc8a](https://github.com/zenodea/renux/commit/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e) · GTK 4.22.4 · [Synthetic evidence, source audits and reproduction scripts](../benchmark/renux-graphics-retention.zip)

**A fixed set of ten small colored backgrounds grew the graphics cache even though the terminal wasn't scrolling.** Reusing the same GTK paths for equal shapes stopped the extra texture growth on the tested renderer. This is a reproducible source of waste distinct from [normal terminal history](renux-growth.md) and the [earlier GMenu reference leak](renux-slowdown.md). It does not by itself establish why a particular Wayland session felt choppy.

## What the code does

1. Each time Renux [draws the grid](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/terminal/termview.zig#L3868-L3874), `drawBackgrounds` [groups runs by color, builds paths, appends the fills, and releases its own path references](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/terminal/termview.zig#L3550-L3627). The grouping prevents seams where adjacent rows meet at a fractional scale. The path is new even if the rectangles didn't move. The [row-node cache](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/terminal/termview.zig#L3350-L3374) does not cache these backgrounds.
2. GTK's GPU renderer looks up a fill by [path object identity, fill rule, scale and subpixel offsets](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedfill.c#L71-L100). The same geometry in a different object can miss. For small masks [GTK packs the pixels into a shared texture and retains a reference to the path](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedfill.c#L180-L265). This packed texture is called an atlas. GTK [uses 1024 × 1024 atlases with at most 256 × 256 per entry](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucache.c#L22-L33). Oversized masks take a different path. Size depends on **the whole group’s bounds**, padding and scale, not just one cell.
3. A stale fill [stays until its atlas is freed](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucachedfill.c#L54-L69). Renux [sets `GSK_CACHE_TIMEOUT=86400` unless already defined](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/main.zig#L76-L80). That changes the [ordinary collection interval and age threshold](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpudevice.c#L12-L108) from 15 seconds to a day. It isn't a guaranteed minimum lifetime; other collection triggers exist.

## Controlled test on the exact release

One 95×33 synthetic terminal on the alternate screen, hidden cursor, fresh private Rex, Xvfb and Mesa llvmpipe OpenGL. No physical GPU, real terminal traffic, tab changes, scrollback feed or custom effects. Each of five phases sent 120 updates at 30/s, 120,124 bytes per phase:

- Foreground color only, then two phases with ten background colors, each covering two separated 15-cell stripes. Changing numbers inside the stripes leave the geometry fixed.
- A third background phase held the text in the stripes **and** the geometry fixed. Only a counter elsewhere changed. This phase alone added eleven more textures in the first baseline.
- Return to foreground color only. Measure the client’s resident memory at this matching endpoint against the first foreground-only endpoint. The three background phases take about 13.5 seconds including settling. CPU is Renux process time for those three phases, including the software renderer; it isn't frame latency.

The test-only comparison intercepted `gtk_snapshot_append_fill` in the disposable child. One arm forwarded the original object. The other held at most 16 paths and passed the retained object when [`gsk_path_equal`](https://docs.gtk.org/gsk4/method.Path.equal.html) matched. It still called GTK for every fill with the current rule and color. Of 3,600 observed calls, 3,590 reused ten objects. This is a **diagnostic**, not a change to the executable or a proposed process-wide hook.

| Comparison | Client RSS change | Live atlas-size textures | CPU during backgrounds |
|---|---:|---:|---:|
| Original paths, pair 1 | +128.6 MiB | 1 → 33 | 1,320 ms |
| Equal paths reused, pair 1 | +1.9 MiB | 1 → 1 | 650 ms |
| Original paths, CPU sets reversed | +129.4 MiB | 1 → 33 | 1,050 ms |
| Equal paths reused, CPU sets reversed | +1.5 MiB | 1 → 1 | 720 ms |
| Two uninstrumented baselines | +129.4 / +128.9 MiB | not observed | 1,120 / 1,240 ms |

All six trials matched the same 795×560 image-region hashes at every sampled endpoint. They do not certify all pixels or transitions. The observer counted 1024² level-zero GL textures of format `0x80e1` minus matching deletes in a single-window fixture. It did not inspect hardware memory. At four bytes/pixel, 32 extra images have a nominal payload of 128 MiB. The agreement with RSS in this **software** test does not imply that GL deletions immediately lower RSS or that hardware drivers account for the same bytes in the same way.

**Smaller reproduction.** Just one fixed 15-character background plus a changing counter elsewhere added a second atlas-sized texture by 360 updates. Two adjacent rows and then two separated rows increased the count to five. A wider 32-character case added none in this run. Across that sequence, +16.1 MiB vs +0.1 MiB with path reuse; hits 896/900. Nine matching endpoint hashes (`shape/data`). This is not evidence that every background or every redraw incurs that cost.

## Why not just lower the global timeout?

With the ten-color fixture, both settings reached 33 observed textures. After 65 s idle, the one-day policy still had 33; the 15 s setting had one. Yet RSS was 486.1 vs 485.5 MiB. Freed texture names, allocator reuse and OS-resident pages are different quantities.

There is a real reason to keep some entries. In a separate fixed-screen fixture with 20,800 distinct CJK code points and a bold repeat, the long-lived cache used 1.74 vs 2.98 CPU seconds replaying the input after 65 s idle in the uninstrumented pair. Repeating ASCII cost about 70 ms in both cases. The high-diversity case is deliberately extreme, not a typing benchmark. See `cache/summary.md` for all six glyph trials.

## Recommendation and remaining uncertainty

Prefer retaining unchanged per-pane background paths over shortening every GTK cache lifetime. Keep the set bounded by the current background groups; release replaced paths and all entries on teardown. Compare actual path geometry, not color alone. Keep the current rule, color, scale handling and overlap. Rapidly changing shapes can still miss. Before shipping, check moving selections, fractional scale, scroll animation, resizes, copy mode, theme changes, multiple panes, teardown, and CPU cost on large paths. The 16-entry experimental pool is not a production design.

On integrated Intel graphics, Linux reports resident system-backed GPU buffers separately from process RSS. Neither the sum nor difference yields unique RAM. Growth during rendering is consistent with this mechanism but **doesn't identify the contents of any live GPU allocation**. No direct hardware texture attribution, long-lived hardware comparison, or keystroke-to-display timing was performed here. The archive includes `driver.md` for counter semantics and `surfaces.md` for other ownership paths. It contains synthetic data only.
