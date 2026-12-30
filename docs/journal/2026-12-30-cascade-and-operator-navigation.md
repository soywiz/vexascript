# Pixi operator navigation and pipelines after cascades

## Reproducing the blocked server

Open the repository root, then `samples/pixi/html.vx`. Follow the plus in
`center + Vec2(0, -16)` into `utils.vx`. Request a definition on the plus
in the declaration of `operator+`, then on the `Vec2` call in `operator-`.

The first jump worked. The second Go request still had no response after
12 seconds over stdio, without VS Code running the test. A stack dump of
the test process put the server in `methodHierarchy.implementations`,
opening and checking every workspace source and its dependencies. The
later request waited behind this work. Testing only the initial jump or
opening just the sample directory missed the expensive path.

Both servers now use the same candidate selection as reference search.
The Go hierarchy only needs the parsed declarations. It can skip semantic
analysis of disk candidates. The spelling filter admits spaced operators
such as `operator +`, then inheritance and the exact method name determine
the result. A file skipped by the filter can still define an intermediate
base class. The per-request cache must allow a subsequent direct lookup.
Open files, including new unsaved overrides, participate in the search.

The private tests count unrelated analysis sessions and check that a
matching disk declaration has no Go analysis attached. These checks do
not depend on machine speed. The shared navigation transcripts cover the
follow-up definition and opening and closing an unsaved override.

## Inferred method hovers

The same reproduction showed incorrect return labels. The TypeScript
analysis already knew the return type of the declaration, but the member
hover built a signature from syntax and supplied `void`. Go used the
binding's initial `any` even though scope analysis had recorded the result.
At a use site the declaration can belong to another document. Both
servers now use the inferred signature in the declaring document while
keeping the hover range on the operator token.

The shared `lsp-inferred-operator-navigation` transcript checks an ordinary
method and two operators with different result types. In Pixi, changing
only the open operator body from constructing a vector to computing a dot
product and back changed both hovers from `Vec2` to `number` and back.

## Cascade parsing and argument checks

Appending `|> %.addTo()` on a new line after `..addTo(stage)` gave MYL1000
in both implementations. A plain call yields `void`, but a cascade retains
its receiver. Parenthesizing the cascade produced the correct MYL2005,
which ruled out topic typing as the cause. Both parsers returned early
after a cascade. They now continue into the pipeline, keeping a pipe on
the right of a cascade assignment inside the assigned value.

Reducing the imported Pixi extension to a local extension found a second
problem. Go skipped method resolution for local extensions and lost the
argument count. Go now resolves local and imported extensions together.
The shared cascade fixtures check single evaluation, assignment precedence,
missing arguments and the receiver type after an edit.

## Editor check

In a temporary VS Code profile with the entire repository open, run the
definition provider and Go to Definition with Go, TypeScript, then Go.
Each run reached the class after navigating the operator. Five additional
operator and constructor pairs per run took 4–15 ms for the operator and
1–4 ms for the constructor. The first operator declaration lookup took
245, 1243 and 144 ms respectively while other tests were running. Load
can affect these timings. The cascade edit produced one
error on `addTo` at 48:14. Supplying `stage` cleared it in each run.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0 and Go 1.27.5.
