---
layout: blog-post.njk
title: "What's new in VexaScript 0.10.0"
date: 2026-07-25
category: Release announcement
version: 0.10.0
summary: VexaScript 0.10.0 adds broader TypeScript support, improved editor tools, self-hosting, FFI, and faster development builds.
tags: blog
permalink: /blog/vexa-0.10.0.html
---

VexaScript 0.10.0 was released on July 25, 2026. It expanded TypeScript
compatibility and improved the CLI, LSP, Monaco editor, and test coverage.

## **Release overview**

| Version | Date | Main changes |
| --- | --- | --- |
| 0.9.0 | 2026-06-13 | First public language, website, playground, CLI, and editor preview |
| 0.9.4 | 2026-06-26 | Last 0.9.x package |
| 0.10.0 | 2026-07-25 | FFI, self-hosting, and broader TypeScript support |

## **Language and TypeScript support**

VexaScript 0.10.0 supports named arguments, brace and tail lambdas, receiver
blocks, property references, annotations, `defer`, cascade and range
expressions, smart casts, enums, accessors, interfaces, modules, JSX, and richer
destructuring.

The compiler also handles more TypeScript declarations. This includes generic
constraints, tuple and readonly array types, mapped and conditional types,
`infer`, template literal types, common utility types, overloads, ambient
namespaces, and imported extension members.

Real packages are used as tests. The sample suite includes React, Preact, React
Query, Pixi, Three.js, Zod, Moment, date-fns, Minimist, and Node declarations.
When a package finds a compiler bug, the repository adds a smaller focused test
instead of changing the sample to hide the problem.

## **Editor and development server**

Hover, definition, references, rename, completion, signature help, diagnostics,
semantic tokens, inlay hints, formatting, and quick fixes now share more of the
same project analysis.

The browser version of Monaco uses the same browser-compatible compiler and
LSP code. Its virtual workspace stores editable files and runtime declarations.
The VS Code and Monaco syntax highlighters are also generated from shared syntax
data.

Repeated Pixi entry rebuilds improved from 212 ms and 201 ms to 52 ms and
45 ms. The server keeps unchanged module types, declarations, and generated
vendor code. The browser still reloads the whole page because Pixi applications
need an explicit cleanup API before safe hot-module replacement is possible.

## **CLI and self-hosting**

The CLI can build projects, create bundles and static output, emit source maps,
compile TypeScript entrypoints, and report phase timings.

The JavaScript compiler can compile its complete TypeScript CLI graph, run the
generated compiler from an isolated directory, and repeat the process for three
stable generations.

## **Foreign functions**

FFI annotations describe library names, symbols, structs, pointers, buffers,
and asynchronous native calls. The compiler generates Deno FFI code from
those declarations. FFI ownership is manual.
