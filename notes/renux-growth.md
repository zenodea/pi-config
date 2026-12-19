# Renux: what grows when a tab keeps running?

2026-12-18 · [Renux `ab5cc8a`](https://github.com/zenodea/renux/commit/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e) · [Synthetic measurements and reproduction scripts](../benchmark/renux-growth.zip)

**A hidden shell can retain tens of MiB without adding a single thread. The same output in a fullscreen terminal does not necessarily do that.** In these tests returning to an idle screen stopped most CPU use but did not free scrollback. Keeping the scrollback did not cause a sustained delay in the foreground typing probe. This is an explanation for a pattern, not an attribution of any particular desktop process's memory to history.

## Separate saved text from repeated redraws

One visible raw-echo tab and twelve connected hidden terminals; no tab switches. Each output phase sent exactly 3,124,224 bytes across the hidden terminals. One cursor command either located the next 16-row block at the top, rewriting the same rows, or at the bottom, scrolling them into history. Two fresh clients changed the order. Memory below is anonymous resident memory in the **Renux client**, not the Rex server, measured via Linux [`smaps_rollup`](https://docs.kernel.org/filesystems/proc.html). See `history/data/cairo{A,B}.json` and `results.txt` in the archive.

| Phase | Client A | Client B |
|---|---:|---:|
| Before output | 63.47 MiB | 64.47 MiB |
| After two rewriting phases and two scrolling phases, 98,304 lines scrolled | 124.71 MiB | 125.36 MiB |
| After ten seconds without producer writes and another foreground probe | 124.71 MiB | 125.36 MiB |
| After erasing only the disposable test terminals' history and screen | 64.80 MiB | 65.54 MiB |

Rewriting phases added **0–0.16 MiB** apiece. The first two scrolling phases each added **30.4–30.6 MiB**, at 40 client threads and 16 sockets at their endpoints. Erasing the synthetic history and screen returned **59.8–59.9 MiB**. No real terminal was cleared. The residual is not by itself evidence of leaked objects.

**Important control for Pi.** In a third client the same 98,304 generated lines added **0.06 MiB** inside the alternate screen and **61.12 MiB** after returning to the primary screen. This is an output replay, not a Pi process. Pi's fullscreen TUI enters that alternate screen (`@earendil-works/pi-tui/dist/tui-alt-screen.js:12,202` in the installed dependency). Ghostty sets its history limit to zero when [creating the alternate screen](https://github.com/ghostty-org/ghostty/blob/e95bed63330cc921f3cf2fe3d14e024396b09d43/src/terminal/Terminal.zig#L5680-L5704). Don't extrapolate ordinary shell history growth to fullscreen redraws. Program-owned chat history is a separate resource.

Renux [keeps up to 24 terminals attached per server and preloads up to 12 per pass](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/rex/server.zig#L1114-L1152). Hidden [streams still write into the terminal](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/rex/stream.zig#L336-L350). [Snapshot decoding opts into compression](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/terminal/term.zig#L138-L152); the [normal write path](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/terminal/term.zig#L264-L270) doesn't schedule idle compression. The [previous compression experiment](renux-lifetime.md) is not in this build.

## Does retaining that history slow typing?

In the two primary-screen runs, the before and after checkpoints had 80 measured letters each. Median / 95th percentile from synthetic keystroke to the matching X11 glyph were **1.63 / 1.99 ms before** and **1.49 / 2.27 ms after** the first 98,304 lines. Across all 800 measured letters, maximum **3.31 ms**. This does not demonstrate a meaningful change either way. Probes ran *after* each burst, not concurrently. Each used 46 letters 57 ms apart, excluded six warmups, checked every echoed byte and 95×33 geometry, and rechecked the glyph seven milliseconds later.

## What costs CPU without growing history?

- **Visible updates.** The exact same 16-row output at 20 updates/s used **2.83%** of one core when visible vs **0.23%** hidden. Single-row updates used **1.52%** vs **0.25%**. Two intervals per condition in mirrored order; the foreground region changed 120 times per visible condition and zero times in the hidden controls (`visible/data/cairoABBA.json`).
- **Status events.** With no changes to captured text in any of 13 terminals, 12 total identical program-status messages/s used **4.00%** of a core vs **0.17%** for ignored control messages. At 120/s, **11.42%** vs **0.75%**. The earlier #43 build at 120/s used **11.08%** vs **0.83%**. No large retained growth in these 74 s runs. See `status/README.md`, `status-results.txt` and `activity.md` for the experiments and source audit. Renux [requests updated status](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/rex/server.zig#L625-L668), then [notifies on reply](https://github.com/zenodea/renux/blob/ab5cc8a75e99da69d317f2bd7d8cd7caed85ad4e/src/rex/server.zig#L850-L881). The high-rate case is a stress test, **not** a claim about a running Pi. Its `dist/modes/interactive/program-status-reporter.js:94–100` skips identical reports.

**Limits.** These are private, synthetic Rex/Xvfb/Cairo experiments on the installed ReleaseFast executable (`88db539d5e66…`), not direct measurements of a Wayland desktop. They separate costs that can occur independently. They cannot explain an individual live application's exact mix of memory, measure monitor presentation or exclude a slow leak. Do not fix rising memory by deleting history. If it keeps rising during long quiet intervals, compare anonymous and file-backed memory separately and profile an isolated reproducer before changing retention.
