---
layout: blog-post.njk
title: "How the Go and TypeScript compilers check each other"
date: 2026-12-20
category: Compiler engineering
summary: "Two independent implementations compile the VexaScript CLI, share executable examples and check that successive builds produce identical JavaScript."
tags: blog
permalink: /blog/go-compiler-self-hosting.html
---

On December 13, 2026, [PR #211](https://github.com/soywiz/vexascript/pull/211)
added an independent Go implementation of VexaScript. Later that day
[PR #212](https://github.com/soywiz/vexascript/pull/212) required both
compilers to check the compiler's own sources with zero diagnostics and
produce identical JavaScript.

## **What runs where**

The [July C++ compiler](/blog/native-self-hosting.html) generated C++ from
VexaScript programs. The project [retired that output format](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-08-27-javascript-only-compiler.md)
in August. Today's native executable is written in Go. Both current
implementations generate JavaScript.

| Component | How it runs | What it does |
| --- | --- | --- |
| TypeScript implementation | JavaScript in Node or a browser worker | Powers the npm CLI and the web editor |
| Go implementation | A native executable built from `cmd/vexa` | Compiles programs and serves editor and tool requests |
| Independent bootstrap tool | A Go executable that calls esbuild | Creates another starting compiler for the self-hosting test |

The npm command and the Go executable have separate parsers, checkers and
emitters. To compare them locally, start at the repository root with the
development dependencies installed.

```sh
go build -o dist/vexa-go ./cmd/vexa
go test ./...
VEXA_GO=dist/vexa-go pnpm parity
```

## **One example, two executions**

The [shared fixtures](https://github.com/soywiz/vexascript/tree/main/testFixtures/parity)
include source files, expected output and conversations with the language
server. A completion test can open a document, request a list, change
the text and request diagnostics. A rename test can compare the actual
edits across files.

Some tests have to stay specific to one implementation. The
[emission audit](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-13-shared-emission-fixtures.md)
found 58 standalone inputs and moved 49 into shared fixtures at that
checkpoint. For example, a single-file transformation can preserve an
unresolved import for a later bundler. A test that asks the CLI to bundle
the same input needs the imported package to be available.

## **Building a compiler with the compiler**

[Self-hosting](/blog/typescript-self-hosting.html) means that the generated
compiler can build another working copy of itself. Here the source program
is the TypeScript implementation of VexaScript.

1. Start with the TypeScript CLI, the Go CLI or the independent esbuild
   tool. Each route produces an executable JavaScript compiler.
2. Run the generated JavaScript on the compiler sources. Run the resulting
   compiler once more on the same inputs.
3. Compare generations two and three byte for byte. The result is a
   *fixed point* when another compilation produces the same file.
4. Require the routes to agree. CI also compares the first Go and
   TypeScript bundles directly, runs a sample and checks Monaco syntax.

The Go compiler is involved in the first step of its route. Timing the
third generation would measure a JavaScript process.

## **Checking the entire source graph**

A CLI often loads commands only when the user asks for them. Checking
just the startup code can miss errors in those commands. The
[CI driver](https://github.com/soywiz/vexascript/blob/main/scripts/selfHostCi.ts)
collects the compiler source files and generates an entry point that
references them all. It places additional imports in a function so that
checking the files does not launch every command and server.

The checked build must finish, report zero diagnostics and emit matching
bundles. A fixed point alone would allow two compilers to reproduce the
same mistake. That is why the suite also runs programs with independently
specified results, including [a case from Question Kingdom](/blog/question-kingdom-compiler-tests.html).
