# Is ast-grep worth it here?

**Pi uses `ast` by default. The benchmark explicitly enables `grep` for comparison.** The structural pattern took about 3.4 ms longer than a literal search in Pi. In the labelled example it avoided five false positives, but it missed the same two real calls as a multiline regex. Neither matching strategy resolves symbols or replaces tests.

## In Pi

Linux x64, Intel Core Ultra X7 358H (16 logical CPUs), Node 26.13.1, ast-grep 0.51.4, ripgrep 16.0.0. One first call followed by 21 trials; numbers in milliseconds. A scripted local model drives Pi. Its time is excluded: the clock runs from `tool_execution_start` through `tool_execution_end`, including preflight and any nested Pi reads/edits. The fixture is a temporary copy of `extensions/chat.ts` (29,754 bytes, two `readChat(file(ctx))` calls). Both edit paths must produce the same bytes. The plain edit gets the exact old and new lines up front; it does not find the calls or validate syntax.

| Tool | Installed Pi 1.10, first | Median | 95th percentile | Previous binding, median¹ |
| --- | ---: | ---: | ---: | ---: |
| `grep`, literal | 7.91 | 4.18 | 4.44 | 4.29 |
| `ast`, search | 55.83 | 7.61 | 8.18 | 6.15 |
| `ast`, preview | 16.99 | 15.87 | 17.32 | 10.67 |
| `ast`, apply the preview | 26.34 | 17.17 | 18.44 | 12.16 |
| `edit`, known lines | 1.65 | 1.15 | 1.39 | 1.24 |
| One-line edit, outside rule scope | 0.76 | 0.47 | 0.60 | 0.54 |
| Same edit, one applicable AST rule, no match | 27.40 | 2.52 | 2.92 | 0.90 |

¹ Previous measurements used the repo's Pi 1.7. Running the new CLI on the same 1.7 harness gave 7.60 ms search, 15.91 ms preview, 17.34 ms apply and 2.49 ms for the scoped edit. Only search was the first AST operation in the session. The first use includes hashing the executable. The rule test uses its own two small files. Many applicable rules or separate edit hunks can multiply the cost. These timings do not predict model latency, token savings or total time to complete a task.

## Accuracy and raw search cost

Target: direct, non-optional TypeScript `setTimeout` calls, not examples in comments, strings, declarations or methods. The script checks start offsets against six positives and seven negatives, not just counts.

| Query | True hits | Missed | False positives |
| --- | ---: | ---: | ---: |
| `rg -F 'setTimeout('` | 2 | 4 | 6 |
| `rg -U '\bsetTimeout\s*\('` | 4 | 2 | 5 |
| `ast-grep run -l ts -p 'setTimeout($$$ARGS)'` | 4 | 2 | 0 |

Both the regex and structural pattern missed `setTimeout /* defer */ (done, 4)` and `setTimeout<[number]>(done, 0, 5)`. The old binding and CLI's `ast` and `relaxed` modes gave the same result. These are specific patterns and a small adversarial fixture, not estimates of accuracy across languages.

| Raw search, median of 11 warm trials | rg literal | rg regex | CLI | Previous binding, serial |
| --- | ---: | ---: | ---: | ---: |
| `setTimeout`, `guard.ts` (13,162 bytes) | 2.16 ms | 2.26 ms | 5.69 ms | 2.07 ms |
| `setTimeout`, 81 extension TS files (1,020,168 bytes) | 5.85 ms | 5.40 ms | 22.33 ms | 122.51 ms |
| `pi.on`, same 81 files | 5.90 ms | 5.54 ms | 23.81 ms | 123.69 ms |

The six extra `setTimeout` hits from both text searches (27 vs 21) were inside JavaScript template strings in `extensions/browser.ts`. Those are useful if you're editing embedded JavaScript, not if you're changing only the surrounding TypeScript. For `pi.on`, all four searches agreed on all 88 positions: grep wins there.

These raw runs include reads, process launch and JSON decoding, not discovery. `rg` returns candidate lines; ast-grep returns full calls and captures. The CLI gets all paths in one invocation; the old extension looped over them serially. **The guarded Pi tool handles one file per call**, not a repository batch. In a separate Linux `wait4` measurement (median of seven fresh processes), the regex/CLI children peaked at about 6/12 MiB for one file and 7/30 MiB for the batch. They exit after each invocation. The two executable files together take 109.4 MiB on disk vs 15.9 MiB for the old bindings.

## Reproduce

From the repository root with Node, `rg` and the repo's development dependencies installed:

```sh
node benchmark/ast.mjs       # labelled cases + raw tools, no model
node benchmark/pi-ast.mjs    # actual Pi tools, local scripted model
```

`pi-ast.mjs` uses the Pi in `node_modules`, not the global command. To include the old native implementation in the raw comparison, set `OLD_AST` to the absolute path of the old `extensions/lib/ast.ts` with its original `vendor/ast-grep/` alongside the extension tree. No old binding is needed for either benchmark by default. Exact timings and checkout counts will change.
