# Running browser games through the compiler and Vite

Question Kingdom initially stopped at a CSS import in the Go bundler. Supporting stylesheet injection and text imports exposed another 54 errors. The same project exercises type-only imports, inferred fields, classes with several levels of inheritance, generic defaults and callbacks. Resolving each parent and its fields in the declaring module fixed missing members without adding game-specific declarations. Diagnostic order follows type-only imports between bundled modules, while JavaScript evaluation order follows runtime dependencies.

## What compiling alone missed

- Both transpile-only builds could finish without a working game. Chromium rejected a call to `DOMParser` without `new` in the Go output and a call to Pixi's `Application` without `new` in the TypeScript output. VexaScript needs declarations for constructor calls and implicit awaits even with diagnostics disabled.
- Restoring constructors still left inherited extension calls such as `..addTo` unresolved. The emitter also needs the selected receiver symbol. A smaller scoreboard example with competing extensions on `HTMLElement` and `Element` picked the wrong extension in two of eighteen native builds. Looking up bases in order of increasing distance made twenty successive builds match TypeScript.
- Accepting the game's generic assertions alone hid an unsafe conversion from an optional number to a type parameter constrained to an actor. The shared type cases now include the corresponding rejection and an incompatible callback.
- Both emitters produced the same JavaScript for `Hero(45). { teammate()?.score = it.score }`. Running it exposed a missing `it` alias in the branch that introduces a temporary for the optional assignment. The score fixture executes the assignment with and without a teammate and checks the call count.

## Regression coverage

Small CLI cases live under `testFixtures/parity/game-*`. The sample harness compares checked and transpile-only browser bundles for Question Kingdom, Pixi and Three.js, including native diagnostics when `VEXA_GO` is set. The game source stays unchanged.

Direct CLI tests missed two broken Vite production builds. The global `*.mjs` ignore rule excluded both documented plugin configurations. CI now builds the plugin before installing the game's local dependency and also builds the external Preact example with its published dependency. For local retests, reinstall the game's dependencies after rebuilding the root package because pnpm can keep an older copy of the plugin.

The manual Chromium check used the game's local assets, stubbed remote font CSS, and exercised movement, jumping, the physics view, pause and restart. It also checked the Preact counter after a click. Browser interactions remain separate from the automated build checks.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
