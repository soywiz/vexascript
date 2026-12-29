# Bundle Pipeline Boundaries

This document captures the current bundling split so future refactors can simplify it without losing the intentional phase boundaries that already exist.

## High-Level Flow

The CLI bundle flow is currently a two-stage pipeline coordinated by `vexa-ts/cli/cliShared.ts`.

1. `createBundledModuleArtifacts(...)` in `vexa-ts/cli/cliShared.ts` loads project/runtime context such as DOM ambient declarations and JSX settings.
2. `bundleModuleGraphAsModules(...)` in `vexa-ts/compiler/modulegraph/moduleGraph.ts` resolves and compiles the local source graph rooted at the entry file.
3. `bundleNodeModuleGraph(...)` in `vexa-ts/cli/nodeModuleBundle.ts` takes the already-emitted local entry source, local-module source map, and parsed TypeScript handed off from step 2, then resolves and wraps remaining package/runtime dependencies into one final ESM bundle.

## Native Go bundle

The Go bundle discovers modules and resolves their dependencies in `vexa-go/compiler/modulegraph`. The compiler can parse resolved files ahead of traversal and prepare ambient and built-in declarations during discovery. `vexa-go/compiler/runtime/jsemit` emits module bodies concurrently before assembling them in graph order.

With `--transpile-only`, dynamically reached TypeScript modules that emit directly from syntax use callable signatures when the body contributes no inferred return type, shared declarations or lowering warnings. The export analysis still visits bodies that supply an inferred function return, getter type or generator type. VexaScript modules and checked bundles use the full analysis.

After collecting exported types from a module emitted directly from TypeScript syntax, the graph keeps its diagnostics and exported extensions for later consumers.

Checked bundles can run full semantic checks for these TypeScript modules in parallel after collecting exported types in dependency order. The graph rechecks in its original order when diagnostics or changed export information require it.

## Current Phase Ownership

### `vexa-ts/compiler/modulegraph/moduleGraph.ts`

Owns local graph preparation.

Responsibilities:

- resolve local relative imports between `.vx`, `.ts`, `.tsx`, and inline asset files
- resolve TypeScript non-relative source imports against project `baseUrl`
- parse and compile local source files through the shared compiler pipeline
- provide imported declarations/types from local dependencies and ambient packages to downstream local-module analysis
- emit module-shaped local sources through the VexaScript emitter
- collect diagnostics and exported types without building editor metadata for TypeScript files whose JavaScript is emitted by the Node bundler, and retain their original parse artifacts
- strip now-internal local import/export syntax when local modules are bundled together
- append Vexa/VexaScript-specific implicit runtime exports needed by downstream bundling/runtime consumers
- return:
  - `entrySource`
  - `moduleSources`
  - `parsedTypeScriptSources`
  - diagnostics/warnings/errors
  - watched files

It does **not** own final `node_modules` graph traversal or the final runtime wrapper that assembles the full executable bundle.

### `vexa-ts/cli/nodeModuleBundle.ts`

Owns package-module traversal and final assembly.

Responsibilities:

- treat `moduleGraph.ts` output as final virtual local sources
- resolve remaining `require(...)` and package specifiers across `node_modules`
- pass through true CommonJS when possible
- transpile remaining package modules when a format conversion is needed
- reuse local TypeScript parse artifacts when the source bytes match
- wrap all bundled modules into the final runtime loader/factory structure
- emit the final single-file ESM bundle
- optionally bridge true Node externals through `createRequire` for `--platform node`; browser-safe rejection remains the default

It does **not** re-run semantic analysis for already-emitted local VexaScript modules.

### `vexa-ts/cli/cliShared.ts`

Owns orchestration only.

Responsibilities:

- load project configuration
- choose ambient runtime declarations
- forward JSX and external-dependency strategy options
- call the two bundling phases in order
- merge watched-file lists and surface diagnostics/errors

It should stay thin and avoid accumulating conversion logic that belongs in either bundling phase.

## Intentionally Different Paths

The current pipeline still has intentional differences:

- local source files go through the full VexaScript parser/vexa-ts/compiler/emitter path first
- already-emitted local modules are not reparsed later
- true CommonJS `node_modules` sources are preserved when no conversion is needed
- JavaScript ESM from `node_modules` goes through the shared parser/emitter path, while true CommonJS `node_modules` sources remain passthrough

Those differences are acceptable today, but they should remain explicit so future bundling work can evolve the pipeline without disturbing the local-module graph contract.

## Refactor Direction

When simplifying this area, preserve these invariants:

- `moduleGraph.ts` remains the source of truth for local graph preparation
- `nodeModuleBundle.ts` remains the source of truth for final package/runtime assembly
- `cliShared.ts` stays orchestration-only
- local emitted module sources are treated as final artifacts, not reparsed
- CommonJS passthrough remains available when no conversion is needed
