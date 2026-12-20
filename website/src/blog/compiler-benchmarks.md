---
layout: blog-post.njk
title: "What the VexaScript compiler benchmarks measure"
date: 2026-12-20
category: Performance
summary: "A guide to checked builds, transpile-only builds, the TypeScript 6 and 7 baselines and the memory cost of parallel checking."
tags: blog
permalink: /blog/compiler-benchmarks.html
---

On December 19, 2026, [commit `167cb066`](https://github.com/soywiz/vexascript/commit/167cb066)
reduced repeated work when compiling VexaScript itself. On a fixed set
of 170 source files, a checked build with the Go implementation went from
1.285 to 1.196 seconds. The same change made little difference when checks
were off. That split tells us where to look for the savings.

## **Two builds of the same program**

The first row below uses `--transpile-only`. VexaScript still parses the
files, resolves imports and infers the information needed to generate
JavaScript. The second row also runs the implementation's own semantic
checks. A successful checked build must finish writing the bundle.

| VexaScript workload | TypeScript before | TypeScript after | Go before | Go after |
| --- | ---: | ---: | ---: | ---: |
| Compiler, transpile only | 3.003 s | 2.875 s | 0.759 s | 0.784 s |
| Compiler, with checks | 9.755 s | 9.548 s | 1.285 s | 1.196 s |

The [benchmark record](https://github.com/soywiz/vexascript/blob/main/docs/compilation-timings.md#local-export-and-declaration-resolution)
pins the input to `726e9210`, Node 24.22.3 and Go 1.25.5 with a four-CPU
quota. It reports medians of four fresh processes per TypeScript variant
and six per Go variant, rotating the order after an excluded warm-up.
The TypeScript CLI ran as a JavaScript bundle. All VexaScript outputs
were byte-identical. The small change in Go's transpile-only time reversed
direction in other runs.

## **What the profiles revealed**

An [earlier Go allocation profile](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-13-native-compiler-profile.md)
found that handling the closing brackets in nested types such as
`Array<Array<string>>` could copy a file's entire token list. This one
operation accounted for about 36% of the sampled bytes allocated in that
unchecked run. The percentage measures bytes allocated. It says little about elapsed time.

The December 19 work targeted repeated lookups. The TypeScript compiler
indexes a module's exports once and detects cycles while following
re-exports. Go reuses declaration resolution for the same source directory
and import specifier. It also starts larger checks earlier so that small
modules can finish while a large one is still running.

A change to the way the checker turned types into text looked promising
in isolation. The [paired runs](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-19-compiler-check-work.md)
measured 9.842 seconds against 9.672 seconds before the change. The team
dropped it.

## **What parallel checking costs**

Go first resolves exported types in dependency order. For TypeScript
modules that can emit JavaScript directly from syntax, up to four workers
can then check the bodies. The compiler preserves module order when
reporting diagnostics. If a checked export disagrees with the initial
pass, the compiler can repeat the work in dependency order.

A separate [December 14 experiment](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-14-parallel-native-type-checks.md)
measured six paired runs on the fixed workload used that day. Median
time fell from 1.929 to 1.513 seconds. Peak resident memory rose from
354.1 to 428.7 MiB. Running several checks at once keeps more data live,
a relevant cost on a small CI runner.

## **Reading the CI report**

Each [CI run](https://github.com/soywiz/vexascript/actions/workflows/tests.yml)
publishes a `self-host-timings` artifact. It times the first compilation
in a fresh process. VexaScript's TypeScript CLI starts through `tsx` in
CI, so the startup cost differs from the local measurements above.

CI also runs the official TypeScript 6.0.3 and 7.0.2 compilers. They
compile the same TypeScript sources with and without `--noCheck` and emit
JavaScript per file. VexaScript produces a single bundle. The official
columns provide context for the end-to-end times. They cannot isolate
the cost of a particular type-checking algorithm.

For a performance change, compare the same column on fixed inputs and
verify the output. A compiler that exits early on an error can look very
fast. The [self-hosting checks](/blog/go-compiler-self-hosting.html)
require the output to exist, run and reproduce itself.
