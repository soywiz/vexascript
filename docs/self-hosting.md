# Compiler Self-Hosting

VexaScript can transpile and bundle its own TypeScript compiler, execute that
generated JavaScript compiler, and repeat the process until the emitted bundle
reaches a byte-stable fixed point.

Run the checked-in three-roundtrip workflow with:

```sh
pnpm self-host
```

An optional first argument selects the output directory:

```sh
pnpm self-host /tmp/vexa-self-host
```

The command emits `vexa-self-host-1.js` through `vexa-self-host-3.js`, verifies
that all three files are byte-identical, executes the last compiler's version
path, and prints the common SHA-256 digest. The automated regression in
`vexa-ts/cli/bootstrap/selfHost.test.ts` additionally uses the third compiler to bundle and run a
normal VexaScript fixture.

## Bootstrap Contract

The first compiler is built by the source CLI. Every later compiler is built
by the JavaScript compiler from the preceding roundtrip, from an isolated
working directory so the development-only source CLI delegation cannot hide a
self-hosting failure.

The compiler entrypoint is bundled with:

```sh
vexa bundle vexa-ts/cli/cli-bin.ts --transpile-only --platform node
```

`--transpile-only` still parses and analyzes every TypeScript source file so
the emitter receives its normal metadata. It only prevents VexaScript semantic
diagnostics from blocking JavaScript emission. This is appropriate for the
compiler sources because `tsc --noEmit` remains their authoritative type check.

`--platform node` emits the `createRequire` bridge used for genuine Node
builtins and external dependencies. Browser bundles remain the default and do
not acquire Node runtime dependencies.

The module graph also honors `compilerOptions.baseUrl` from the nearest
`tsconfig.json`. This is how imports such as `compiler/vfs` resolve through the
same local graph as relative imports instead of leaking into runtime package
resolution.

## Fixed-Point Requirement

A successful first execution is not sufficient. The checked-in workflow
requires three identical generations:

1. source compiler produces compiler 1;
2. compiler 1 produces compiler 2;
3. compiler 2 produces compiler 3;
4. compiler 3 compiles and runs an ordinary fixture in the automated test.

Byte equality catches nondeterministic graph traversal and emitter drift in
addition to syntax or runtime failures.

The CI workflow runs the TypeScript implementation, the native Go CLI and an
independent esbuild executable as bootstrap seeds. It checks that every chain
reaches the same byte-stable result and that the generated CLI compiles the
smoke sample and emits the expected Monaco syntax. The native Go seed also
executes both checks on its first generated compiler. CI also requires byte
equality between that first compiler and the TypeScript compiler.

The workflow publishes VexaScript's TypeScript and Go times side by side for
the compiler, the Collections example and Hello World. Each workload has a row for
`--transpile-only` and a row with VexaScript checks enabled. The checked
compiler uses a VexaScript entrypoint importing the compiler's TypeScript
sources, which selects the VexaScript checker in both CLIs. A diagnostic count
in a timing cell marks rejection before JavaScript emission.

The two compiler rows also compare the official TypeScript 6 compiler written
in TypeScript and the official TypeScript 7 compiler written in Go. Both use the
same TypeScript source files as the checked VexaScript workload and emit
individual JavaScript files. Their unchecked row uses `--noCheck`. The
TypeScript versions are pinned in the workflow and printed with the timings.
To include either compiler locally, pass its executable with `--typescript-6`
or `--typescript-7` to `pnpm self-host:ci`. To time the Go executable
directly, select it from the official platform package.

Each sample cell is the median of five fresh CLI processes. CI compares
successful bundles for the same entrypoint across implementations and modes.
Subsequent JavaScript generations are reported under the fixed-point checks.
