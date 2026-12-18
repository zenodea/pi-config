# Renux after hours: a menu leak and a separate delay after tab activity

**Renux leaks sidebar menu objects, even when switching between two existing tabs.** A small experimental ownership fix stopped the measured leak. It did **not** eliminate brief typing delays after tab activity. A separate test implicated GTK's timing of screen updates. Neither result proves why a particular desktop session feels slower after hours.

[Evidence and experimental diff](../benchmark/renux-slowdown.zip) · [Earlier history and hidden-pane controls](renux-lifetime.md) · [Installed build and baseline](renux-performance.md)

## What Overtop established

In the previously examined history, one **pre-upgrade** desktop Renux process had 2,600 observations in just under seven hours, with no gap over 11 s. Hourly median resident memory rose from 367 to 762 MiB; median thread count rose from 39 to 86. CPU averaged 24.6% of one core in the busiest hour but fell to 10.5% in the final hour, when memory was highest. These are means of sampled percentages, not integrated CPU times. Workload, visible panes and thread count were not fixed. This is not seven hours of data on the latest build.

Source: Overtop local recorded snapshots, matched by installed executable (including its Linux ` (deleted)` suffix), PID and start time, excluding test clients. See Overtop `f773ced`, `src/linux.rs:155–220` for process identity and per-core CPU, `src/model.rs`, `src/codec.rs` and `src/store.rs` for fields, sampling and storage. No private history or process list is in the bundle. The investigation below used synthetic inputs only. Process counters cannot show the time between a key and its appearance.

## 1. What survives when a tab closes?

On the installed release (`5a0d7b3219b3`), `src/app/app.zig:2353–2392` rebuilds the host filter **before** deciding whether it can reuse the rows. The filter makes an “all hosts” item and one per host, even for a normal switch. A structural change can rebuild the session and window menus for **all displayed rows**, not just the new tab (`:2656,2739,2756–2767,5992–6014,6034–6044`). This makes activity and the size of the sidebar more relevant than elapsed time alone.

The caller owns each [new item](https://docs.gtk.org/gio/ctor.MenuItem.new.html) and [new menu](https://docs.gtk.org/gio/ctor.Menu.new.html). [Appending](https://docs.gtk.org/gio/method.Menu.append_item.html) [copies the item's attributes and links](https://docs.gtk.org/gio/method.Menu.insert_item.html); the caller still needs to release the item. [Setting the button's menu model](https://docs.gtk.org/gtk4/method.MenuButton.set_menu_model.html) also leaves ownership with the caller. Renux didn't release those temporary references. The experimental diff releases the four kinds of temporary item after append and the two row models after attaching them. It leaves the persistent filter and footer models alone.

**Direct object counts.** A test-only wrapper counted newly constructed objects and observed their disposal with [non-owning callbacks](https://docs.gtk.org/gobject/method.Object.weak_ref.html). A single local host, one session, two base tabs. Numbers below are added live objects relative to the warm baseline, before the final four control switches.

| Workload | Installed: models / items | Experimental: models / items |
|---|---:|---:|
| 100 switches, no tabs created or closed | +0 / +200 | +0 / +0 |
| 50 temporary tabs created, shown, switched back and closed | +350 / +1,652 | +0 / +0 |

In the second test another four ordinary switches brought the installed count to +1,660 items. The precise number of filter rebuilds can vary with event timing. Both versions still showed the original tab, and Rex reported the original two IDs in order. See `refprobe/*.json` in the bundle. These are observed constructor/disposal counts, not an estimate from memory usage.

**Independent allocation check.** With [gperftools heap profiling](https://gperftools.github.io/gperftools/heapprofile.html) in a fresh client per build, additional live allocations after 200 cycles, a 10 s quiet interval and four more switches were **5,309,194 → 472,834 bytes** (5.06 → 0.45 MiB; 91% less growth). Count growth: 110,950 → 9,486 allocations. The largest positive stacks on the installed build point to `rebuildFilterMenu`, `windowMenu` and `sessionMenu`. These are allocator-accounted live bytes, **not** total resident memory or the exact size of all leaks. The profiler changes the allocator. Non-menu growth remains. See `memstudy/` and `menutest/`.

**Without the profiler** the same 330-cycle test showed:

| Extra resident memory vs each client's start | After 110 | After 220 | After 330 | After 10 s quiet and another probe |
|---|---:|---:|---:|---:|
| Installed | 8.88 MiB | 12.72 MiB | 16.47 MiB | 16.47 MiB |
| Experimental | 6.89 MiB | 6.90 MiB | 6.90 MiB | 6.90 MiB |

From cycle 110 to 330, the difference is **7.59 MiB more versus 12 KiB more**. The initial increase is not eliminated. No basis for attributing the desktop's entire rise to this leak. The figures come from `returntest/{raw,menu}.json`, not the profiler. One paired trial per test, not independent runs for each checkpoint.

**Scope of the fix.** The test-only ReleaseFast build (`092080f02213`) passed 162 tests, six integration tests skipped. After five dynamic tab cycles the UI probe opened the filter, session and window popovers, checked the test action targets, activated the session toggle twice and confirmed two → zero → two visible window rows. It did not activate destructive actions or test remote hosts. The patch is inside the evidence bundle, applies after the two prior performance patches, and does not include the history-compression prototype. Nothing installed or changed in the Renux checkout.

## 2. Does removing the leak make typing faster?

Not measurably in this test. The same two tabs stayed open. Each probe typed 96 alternating letters in one fixed cell without scrolling, checked the input byte and 95×33 geometry in the terminal, and required the correct 48×32 pixel region, checked again 7 ms later. Timings run from synthetic X11 key injection to the observed glyph. Median / nearest-rank p95 in milliseconds:

| Build | Fresh | After 330 cycles | After quiet |
|---|---:|---:|---:|
| Installed | 1.13 / 1.71 | 1.58 / 1.82 | 1.13 / 1.68 |
| Experimental | 1.12 / 1.71 | 1.12 / 1.81 | 1.13 / 1.74 |

Averages hide the noticeable part: across probes after 110, 220 and 330 cycles, **nine keys on the installed build and eight on the experiment** took over 5 ms to appear, all among the first four letters. Worst waits: 17.67 and 15.86 ms. Every one of those keys reached the echo process in under 0.87 ms. No slow keys in fresh or quiet probes. This separates the remaining stalls from the menu ownership bug.

## 3. A delay after just one tab cycle

A follow-up used **only the installed build**. One temporary tab at a time, then ten letters. Alternate a short and a long delay after the close command returns. Each condition has seven ten-key probes. A second process ran the identical script with GTK frame synchronization disabled **only inside the disposable test**, as a diagnostic.

| Start of typing | Normal: keys >5 ms / p95 | Diagnostic: keys >5 ms / p95 |
|---|---:|---:|
| Before any cycle | 0/40 · fresh control | 0/40 · fresh control |
| About 253 ms after close | 29/70 · 15.91 ms | 0/70 · 2.38 ms |
| About 1,004 ms after close | 5/70 · 18.29 ms | 0/70 · 2.22 ms |

With normal scheduling, the short-delay stalls occurred in all seven probes and only on keys 1–5; at the longer delay only the **first** key stalled, in five of seven probes. The higher p95 in that row reflects a handful of long waits, not more frequent stalls. All delayed bytes reached the echo process within 0.84 ms. Exploratory timing check: all 28 gaps between the first five visible letters at the short delay landed within 1.5 ms of a multiple of 16.67 ms, versus none of the 28 input gaps. See `tailprobe/`, GTK [frame clock](https://github.com/GNOME/gtk/blob/4.22.4/gdk/gdkframeclockidle.c) and [debug options](https://docs.gtk.org/gtk4/running.html).

This strongly implicates **when GTK schedules frames** on this test display. It does not identify the responsible widget or isolate switching from closing. Disabling synchronization cost **0.93 → 7.78 seconds of client CPU in about 21 seconds** (8.4×). Do not deploy that workaround. One sequential run per mode with a fixed typing cadence. These are software-rendered Xvfb/Cairo pixels, not physical display times, Wayland or a real GPU. The desktop symptom may have another contributor.

## What to do next

1. Treat the menu reference fix as a memory fix. Keep it separate from renderer changes and any optional history compression.
2. Trace which widgets still request frames during the first second after switching, opening and closing separately. Check the time from foreground redraw request to actual presentation before changing effects or pacing. The next useful real-world observation is whether a fresh pane is also slow after the client has been undisturbed for several seconds.
3. If degradation persists at rest, isolate status traffic, image placements and GPU cache turnover rather than blaming the clock. A [normal echoed key](renux-lifetime.md) does not require a walk over all sessions. Status events can trigger all-row work (`src/app/app.zig:1716–1727,2962–2973`); retained image placements have a separate scroll-to-bottom path (vendored Ghostty `src/terminal/render.zig:2119–2141,2253–2306`). See `topology.md` in the bundle for source traces and falsification tests.
4. `src/main.zig:76–80` sets the [GTK GPU cache timeout](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpudevice.c#L12-L108) to 86,400 seconds unless already set, versus the 15-second default. This changes resource aging, not a universal shader timer or full scan on every key. [Collection walks the cache](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgpucache.c#L780-L841); [GL programs](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskgldevice.c#L138-L185) and [Vulkan pipelines](https://github.com/GNOME/gtk/blob/4.22.4/gsk/gpu/gskvulkandevice.c#L280-L328) have separate device lifetimes. No evidence yet that this caused the reported slowdown. See `renderer.md` in the bundle. The new Cairo trials did not exercise that cache.
