# Which idle-looking Pi screens keep Renux rendering?

2026-12-19 · [Synthetic evidence, controls and reproduction](../benchmark/renux-idle-rendering.zip) · [Renux PR #46](https://github.com/zenodea/renux/pull/46) · [Background memory investigation](renux-backgrounds.md)

**An untouched Pi welcome screen can keep a visible Renux window drawing indefinitely.** Leaving a completed conversation open is different. In these isolated tests there was no default high-frequency redraw loop when terminal contents were still. This identifies a reproducible source of activity, not the contents or cause of any real session. No live terminal state was inspected or changed.

## Follow the work from Pi to the window

[The welcome extension](../extensions/welcome.ts#L169-L234) requests a new render every 67 ms while the initial picture is shown. Text in the transcript or editor ends it for that session. In a separate 132×42 pseudo-terminal test it rewrote 3,373 rows in six seconds, sending 1,449,316 bytes across 89 output blocks. A draft, a completed transcript and a quiet `/chat` over completed history produced no bytes in their tested windows (six, six and 35 seconds).

The next test ran Pi 1.10.0, the repository extensions, Rex and the exact patched Renux release in disposable private displays. One trial used default cursor settings, another added the bundled cursor smear. Each row is a five-second observation after startup or transition, not an estimate of whole-system energy use. CPU percentages are fractions of one logical core, including Mesa software rendering in the Renux process. `Changes` counts observed differences in a large X11 terminal region, not physical display frames.

| State | Renux CPU, default | Renux CPU, smear | Changes, default / smear |
|---|---:|---:|---:|
| Visible welcome | 14.88% | 14.23% | 74 / 74 |
| Same window, synthetic Pi process paused | 0.004% | 0.004% | 0 / 0 |
| Resume the same Pi | 14.73% | 14.07% | 75 / 75 |
| Hide the X window, Pi still running | 0.33% | 0.35% | 0 / 0 |
| Show it again | 13.91% | 17.89% | 75 / 86 |
| Enter a draft | 0.12% | 0.13% | 9 / 9 |
| Waiting for model after one chunk | 1.58% | 1.64% | 78 / 78 |
| Open `/chat` over that wait | 0.62% | 0.60% | 0 / 0 |
| Close `/chat`, still waiting | 1.62% | 1.66% | 78 / 78 |
| Completed conversation | 0.16% | 0.18% | 10 / 10 |

The frozen image stayed visible. Only the private producer was paused, not Renux or Rex. Merely hiding the window was different: the Pi process still used 5.56–5.80% of one core to generate output. Unmapping an X window is not the same as covering or minimizing a native Wayland window. The restored view can have additional changes such as a blinking cursor.

## Other controls

[Pi's working indicator](../extensions/working.ts#L49-L98) updates its spinner every 80 ms with a separate one-second clock even while a mock provider sends no more text. It rewrote one row per block, not the whole picture. `/chat` over the same waiting agent kept transmitting short synchronized cursor-hide sequences with zero row rewrites. Replaying those 22-byte blocks or writing identical text at 80 ms intervals produced no observed X11 damage after settling. Alternating one row produced 63 region changes in five seconds in both controls. Input bytes do not count displayed frames. The hidden spinner did still cost Pi itself 2.66–2.80% of a core in `/chat`, versus 1.51–1.61% while waiting with that spinner visible. Suppressing work under a fully opaque overlay is worth investigating separately, provided incoming chat events, typing indicators and the restored transcript stay current.

A single `working` status is also different from repeated status traffic. Eight status transitions across visible and background tabs were verified at the private server. They changed the UI initially, then all ten six-second resting windows, including baselines, had zero further damage and zero measured client CPU ticks (10 ms resolution). [Repeated reports can still cost CPU](renux-growth.md). The usual [cursor blink timer](https://github.com/zenodea/renux/blob/1dbc03d570edb3c0f0ec942f2f517c4383272221/src/terminal/termview.zig#L806-L841) requests a draw every 530 ms only when eligible. Explicitly showing a cursor alone did not guarantee a blinking cursor in the raw terminal control. See the archive's `source.md` for shader, status, focus and visibility conditions.

## Interpretation

The first diagnostic is to compare a visible, untouched welcome screen with a completed conversation or an unsent draft in the same environment. No global shader, cache or frame-rate change is justified. This test did not reconstruct real window visibility, program output, selected settings, hardware GPU activity or overnight usage. A moving application, another animation or frequent control events can keep a graphics client active without a leak. These tests do not establish an input-latency effect.
