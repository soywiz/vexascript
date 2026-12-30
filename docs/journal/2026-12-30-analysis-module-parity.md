# Analysis module parity and utility type substitution

## Why the implementations disagreed

A direct annotation such as `Awaited<Promise<number> | PromiseLike<string>>` worked in both checkers. Changing only the spelling to `Unwrap<T> = Awaited<T>` made the TypeScript checker reject a valid string. Generic substitution and alias expansion had their own loop that stopped at a union. Async inference used a separate recursive function that handled unions. The remaining `awaitedUtilityType` handles all three cases. Its cycle guard follows the current path so two branches can share a promise node. A single global visited set would leave the second branch wrapped.

Ordinary flow narrowing falls back to an unknown type when it removes every union member. Reusing that fallback for `NonNullable<null | undefined>` let invalid assignments through. Utility types now keep their own empty result, `never`. Testing just the utility missed the related case in the runtime declaration, `T & {}`. Reducing the intersection before substituting the parameter erased its non-nullish restriction. The checker now retains that intersection through binding. The Go checker also rejected primitive values against the empty structural type. Its comparison now distinguishes `{}` from the built-in `object` after distributing source unions.

The iterator element helper already knew about `AsyncIterableIterator`. A separate TypeScript list for explicit generator returns missed it and wrapped it again in `AsyncGenerator`. This produced both a false assignment error and an incorrect expected type for `yield`. The two backends now use `isGeneratorTypeName` in the iteration module, shared by iterator classification and generator checking.

## Organization and risks

Relative to `f5f3c0f2`, analysis grew from 11 to 32 paired module names. TypeScript's TypeChecker went from 573 to 486 method declarations. Scope and cache ownership stay in the checker. The extracted functions work on resolved inputs. In Go the predicates and property helpers previously lived in query, flow, assignment and call files. Both sides now put this work in `typeClassifiers` and `propertyNames`. There are still four TypeScript-only and 34 Go-only analysis modules. Counting matches excludes test and declaration files and says nothing about semantic equivalence.

The first extraction left local variables shadowing the imported class and template helpers. TypeScript compilation caught this and CLI tests confirmed the runtime failure. A second attempt that moved one of four identical literal lookups missed the checked annotation path. Generic template declarations started producing MYL2003. The four paths that accept templates now share a lookup. The loose generic path that must retain unresolved parameters keeps its literal-only check.

## Verification

Run the CLI parity fixtures with a fresh Go binary in `VEXA_GO`. The cases `promise-types-awaited`, `type-utilities-error`, `type-utilities-non-nullish` and `generator-iterator-result` mix valid and invalid expressions. Checking the full diagnostic transcript catches both missing errors and extra errors. The two graph tests in `typeUtilities.test.ts` exercise cycles and shared branches directly.

The same three standalone sources produced 17 matching errors across two temporary VS Code profiles and a Chrome language worker. Removing the invalid lines cleared every error. Restoring those lines in VS Code restored the original errors. Open a VexaScript document before querying the active backend. Activating the extension without a document initially returned an undefined backend. The test driver verifies the saved results because the editor host can exit successfully after an assertion failure.

The strict bootstrap compared the first Go and TypeScript bundles, verified the independent seed and checked the full compiler graph with both checkers. The three routes reached the same fixed point. Both checkers reported zero diagnostics. The CLI smoke test also produced identical output.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
