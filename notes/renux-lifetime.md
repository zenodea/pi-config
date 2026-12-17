# Does Renux slow down over time?

I reproduced **memory growth, not a progressive typing stall**, on the newly installed release `5a0d7b3219b3`. This was an accelerated workload over minutes, not an hours-long desktop test. Elapsed time, retained output, number of panes, visible activity, compositor state and Pi's own history are different variables. No live user sessions were measured or changed.

[Raw results, synthetic workloads, test output and experimental patch](../benchmark/renux-lifetime.zip). The `optimized` candidate in the [previous evaluation](renux-performance.md) is now the installed build. `history` in this study is a **different, uninstalled prototype**.

## Same terminal, same test, more history

One client, one private Rex server, one synthetic raw-echo process. After each load phase, redraw the same visible screen. Inject alternating `x`/`m` keys 57 ms apart, check terminal-side byte and timestamp, and compare the center of the glyph against a reference, then again 9 ms later. Discard six warmups and pool 40 measured keys per checkpoint. Input probes run **after** each workload, not during the flood. Columns below are medians and nearest-rank 95th percentiles; resident memory is the Renux process at the end of that phase, not the total system footprint.

| Phase | Keys | Key → glyph median / p95 (ms) | End resident MiB |
|---|---:|---:|---:|
| Initial two probes | 80 | 3.12 / 4.10 | 367.6 |
| 1,440 fixed-screen rewrites | 120 | 3.48 / 4.30 | 370.9 |
| First 92,160 generated scrollback lines | 160 | 3.62 / 4.68 | 431.1 |
| Another 92,160 generated lines | 160 | 3.42 / 4.09 | 434.5 |
| After 15 s without output | 40 | 3.68 / 4.35 | 434.5 |
| Reopen only Renux, same Rex session and producer | 80 | 3.56 / 4.17 | 297.8 |

The first 14 checkpoints spanned 149 s, then a fresh client connected. None of the 640 measured keys took 10 ms. Memory rose rapidly, then leveled off. Reopening reduced resident memory by ~137 MiB but did not restore the initial latency. The new client also had different runtime caches, and Rex memory increased from 66.8 to 86.9 MiB. The entire client delta cannot be assigned to scrollback. A renderer, driver, scheduler or input-method problem after hours is not ruled out.

**Other controls.** In a separate Cairo run, 13 tabs stayed open and the same foreground probe ran while 0/4/12 hidden writers were active (one or 23 rows per update at ~20 Hz). The client used 1.65/1.90/2.57% of one core; p95 was 1.70/1.71/1.75 ms. In a third private run, creating, showing and closing 330 temporary tabs returned to the same two tabs. After 10 s idle, anonymous client memory was up 9.76 MiB, total resident memory up 10.26 MiB, but 30 matched switches used 540 ms client CPU both times. Switch p95 was 18.93 → 19.24 ms. No growing descriptor, socket or thread count. Retention alone does not prove a leak. See `turnover/raw.json`, `parked/data/cairo1.json` and `aging/data/gl3.json` in the bundle.

## What can be improved

Renux opts into compressed history when decoding an incoming Rex snapshot, but ordinary output originally had no incremental compression pass (`src/terminal/term.zig:140–158,264–266`, Renux `c7e5413` + both patches from the first evaluation). The bundled Ghostty library explicitly leaves this to the caller. Its `ghostty_terminal_compress` API keeps logical contents and the configured limit, excludes the active viewport, and restores older text on demand. See Ghostty `e95bed63330cc921f3cf2fe3d14e024396b09d43`, `include/ghostty/vt/terminal.h:45–54,3656–3699`, `example/c-vt-compression/src/main.c:8–28,64–98`, `src/terminal/PageList.zig:5424–5494`.

I built a scratch version that waits two seconds after activity and compresses one eligible page per low-priority callback. In two 92,160-line trials per build (installed → prototype → prototype → installed), retained client memory **above each trial's own starting point** after settling was:

| Build | Trial 1 | Trial 2 |
|---|---:|---:|
| Installed | 65.1 MiB | 62.8 MiB |
| Idle compression | 1.7 MiB | 1.9 MiB |

That is **about 62 MiB less retained memory in this one repetitive text workload**, not a general speedup or an estimate for every pane. The prototype spent ~10 ms of client CPU during each quiet interval versus 0 ms recorded on the installed build (10 ms tick resolution). In a separate 12,000-line test, sampled text hashes matched after scrolling and four reflows, including the first line; accessing old text brought memory back. First resize was 80.8 → 90.0 ms in that one pair. 163 unit tests passed, six integration tests skipped. There is no evidence yet it fixes the reported lag.

**Not ready for installation.** Review identified postponed compression under a continuous spinner; scrollback touched by select-all/copy can stay resident. First-use costs for copy, resize and searching, multi-pane idle work and cancellation deserve real tests. The unit test exercises the content and source transitions but does not alone prove that compression occurred. The bundle includes the exact experimental diff for reproduction, not as a recommendation to apply it.

## What would distinguish the remaining causes?

A useful next measurement is a paired sample **on the actual desktop while it feels slow**, and again after reopening just the client, without changing the Rex session. Start with only process counters (age, memory, CPU, thread and descriptor counts) and the user's observation of a fresh pane. No terminal text, keystrokes, screenshots or settings are needed. If the counters stay flat but motion degrades, separately measure frame delivery with permission. Resource counters alone cannot establish input latency. Other source leads and their falsifiers are in the bundle's `source-audit.md`.

All current tests were private Bubblewrap/Xvfb environments, no hardware GPU or Wayland presentation. The single-pane test used software OpenGL and bundled cursor smear (minimum jump 1); the independent parked-pane and tab tests used Cairo. These are separate controls, not comparable absolute timings. The benchmark bundle documents the exact scripts and CPU masks. No executable was installed as part of this study.
