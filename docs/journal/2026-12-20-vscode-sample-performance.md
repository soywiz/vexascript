# VS Code sample performance and type resolution

## Measurement

I opened the VexaScript repository root with Microsoft VS Code 1.151.1 on
Linux x64 under Xvfb. The local development extension started its bundled
TypeScript language server over stdio. The extension host requested
completions with `vscode.executeCompletionItemProvider` and observed real
diagnostics with `vscode.languages.getDiagnostics`. Timing and cache logging
were enabled. Word-based suggestions were disabled. Files remained on disk
unchanged. See [the extension test instructions](../../plugins/vscode/README.md#test-completions-and-diagnostics-in-vs-code).

The baseline was commit `1a23d5cc`. Each run used a fresh profile, the same
workspace, sample order and installed dependencies, without a concurrent
local build. The first file includes extension activation. Subsequent files
share the running language server. Each number measures elapsed milliseconds
in the editor host. This measures provider responses and excludes drawing
the suggestion widget. One run per revision gives a comparison, not a latency
guarantee.

## Completions

Each pair gives the baseline followed by the updated extension. First is
time from opening a file until the expected suggestion is present. Repeat
is the median of six requests at the same cursor. Edit is the median of
three requests immediately after shortening the member to one character,
including the time to apply the edit. A dash means the correct member did
not appear in the baseline, so its response time is omitted.

| File under samples | Expected | First (ms) | Repeat (ms) | Edit (ms) |
| --- | --- | ---: | ---: | ---: |
| hono/main.vx | param | 4398 → 2667 | 179 → 38 | 1119 → 269 |
| hono/server.vx | param | 1071 → 596 | 210 → 42 | 1692 → 694 |
| drizzle/main.vx | name | — → 1148 | — → 57 | — → 246 |
| kysely/main.vx | selectFrom | 766 → 527 | 237 → 46 | 325 → 99 |
| effect/main.vx | flatMap | 867 → 606 | 184 → 59 | 281 → 88 |
| zod/main.vx | parse | 10918 → 7375 | 127 → 45 | 1171 → 45 |
| pixi/html.vx | resize | — → 1152 | — → 73 | — → 300 |
| threejs/html.vx | set | 965 → 560 | 298 → 53 | 484 → 188 |

All 80 final completion probes found the expected member. Warm requests
were consistently under 75 ms at the median. Initial dependency loading in
Zod and feedback during Hono server edits still deserve attention.

## Diagnostics

I assigned a string to a number and, separately, changed the selected
member to `vexaMissingMember`. The two latency columns show time from
applying each edit until VS Code reported the corresponding error. The last
column shows the two final undo latencies in the same order. Diagnostics
were polled at 15 ms intervals. The server coalesces changes with a 500 ms
idle window, so scheduling contributes to these numbers.

| File | Type error (ms) | Missing member (ms) | Clear after undo (ms) |
| --- | ---: | ---: | ---: |
| hono/main.vx | 740 → 593 | 809 → 508 | 682 / 660 |
| hono/server.vx | 1795 → 628 | 1300 → 873 | 683 / 873 |
| drizzle/main.vx | 339 → 519 | 532 → 521 | 623 / 645 |
| kysely/main.vx | 386 → 339 | 534 → 553 | 517 / 563 |
| effect/main.vx | 513 → 248 | 514 → 522 | 516 / 516 |
| zod/main.vx | 2070 → 1815 | 1591 → 1258 | 1146 / 1159 |
| pixi/html.vx | 340 → 743 | 703 → 685 | 697 / 696 |
| threejs/html.vx | 443 → 368 | 627 → 624 | 628 / 508 |

All 16 induced errors appeared and cleared. The final run had no errors in
unmodified samples. The original Hono server reported two spurious errors.
Type-error detection slowed in Drizzle and PixiJS in this run. Repeating
the test under different load is useful before changing the idle window.

## Investigation

The first Hono test overlapped the compiler suite. I discarded that timing.
With the repository open, repeated requests were still slow even when the
analysis cache reported hits. A separate stdio trace of ten Hono completion
requests counted 32,267 directory reads under the repository root and only
41 with Hono as the root. Keeping the repository open matters for reproducing
the issue. Reusing the directory listing for clients that watch workspace
changes reduced the root trace to 787 reads. File and root changes invalidate
the listing. Other clients still rescan. Indexing now parses a file once and
defers semantic analysis until requested. Profiling also identified regular
expression construction and type serialization for substitutions that
could not match.

Hono's request class and an unrelated private alias in client typings have
the same name. The alias took precedence even for a generic class reference,
which lost the type of the parsed JSON body. A separate reduced example
showed a method type parameter capturing its class parameter. On the Go
side a numeric reduction of a string array selected the element overload
before considering the initial accumulator.

The Drizzle and PixiJS hovers already knew the members. The completion path
lost mapped keys and common union members when resolving a type by its
display name. The updated path consults the checked receiver. Shared LSP
transcripts verify the exact labels, types, ordering and call snippets in
both implementations. The desktop timings apply to the bundled TypeScript
server only.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
