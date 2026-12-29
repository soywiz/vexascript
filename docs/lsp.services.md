# LSP Services

This document describes the current Language Server Protocol feature surface in VexaScript and the main implementation notes behind it.

## Core Language Features

The following core editor/navigation services are implemented:

- `textDocument/completion`
- `textDocument/hover`
- `textDocument/definition`
- `textDocument/references`
- `textDocument/rename`
- `textDocument/prepareRename`
- `textDocument/declaration`
- `textDocument/typeDefinition`
- `textDocument/implementation`
- `textDocument/signatureHelp`
- `textDocument/documentHighlight`
- `textDocument/documentSymbol`
- `workspace/symbol`
- `textDocument/semanticTokens/full`
- `textDocument/semanticTokens/range`
- `textDocument/inlayHint`
- `textDocument/codeLens`
- `textDocument/foldingRange`
- `textDocument/selectionRange`
- `textDocument/linkedEditingRange`
- `textDocument/callHierarchy`

## Diagnostics And Code Actions

The following diagnostic and code-action services are implemented:

- `textDocument/publishDiagnostics` (push model)
- `textDocument/codeAction` (quick fixes)
- `workspace/diagnostic` (reports open workspace documents; push diagnostics remain enabled)

## Formatting

The following formatting services are implemented:

- `textDocument/formatting`
- `textDocument/rangeFormatting`
- `textDocument/onTypeFormatting`

## Workspace And Commands

The following workspace-level services are implemented:

- `workspace/executeCommand`
- `workspace/configuration`
- `workspace/didChangeWatchedFiles` (server-side handling)

## Feature Notes

- Completion includes in-scope symbols, builtin types, and auto-import suggestions.
- Signature help supports functions and constructor calls (`new Class(...)`).
- Inlay hints provide inferred type hints and parameter name hints, including constructor calls.
- Document symbols include top-level declarations and class members.
- Workspace symbol search scans `.vx` files in source roots.
- Code actions include declaration-keyword replacements, auto-import fixes, and bidirectional rewrites between `if`/`else if`/`else` chains and `match` expressions. Their workspace edits are returned inline so a selected quick fix applies on its first invocation. Consecutive standalone `if` statements whose branches end in `return` or `continue` are treated as an implicit chain, with an immediately following `return` used as its optional fallback. Repeated `subject == value` or `subject === value` conditions use a subject match, while heterogeneous conditions use a condition match. An exhaustive standalone `match` can also move a `return` shared by every arm outside the expression, or move a simple assignment outside when every arm assigns to the same stable target.
- Diagnostics include parser and semantic issues, and keep semantic checks enabled after parser recovery.
- Semantic tokens provide semantic highlighting for keywords, operators, literals, and symbols (`full` + `range`).
- Formatting supports both full-document and selection/range requests.
- Formatting keeps `import { ... } from "..."` statements on a single line, wrapping named bindings one per line only when the line would be too long, groups consecutive imports together, and separates the import group from the rest of the code with a single blank line.

## Additional Coverage Notes

- Semantic diagnostics include a dedicated code for duplicate switch defaults.
- Semantic tokens classify regular expression literals with string-like token coloring.
- Definition is hierarchy-aware on method declarations: an override navigates to its nearest base declaration, while a hierarchy root offers its connected overrides. Declaration, type-definition, and implementation requests reuse the same project-aware semantic resolution.
- Document highlights include reads, writes, and declarations for the same semantic symbol, including implicit class-field assignments. The VexaScript theme provides persistent occurrence colors so the semantic result remains visible after the provisional editor highlight is replaced. Reference code lenses, folding ranges, nested selection ranges, and linked editing ranges are also available.
- On-type formatting handles newline indentation and closing braces.
- Call hierarchy reports same-document function calls.
- Workspace diagnostic pulls report open documents. Configuration and watched-file changes refresh open-document diagnostics and invalidate changed project files.

## Monaco Editor Parity

The website's Monaco embeds (`website/src/assets/vexa-embed.ts`, with the supporting modules in `website/src/assets/monaco/`) reach feature parity with the VS Code extension without running an LSP server. Instead of speaking the protocol, they register Monaco language providers that call the compiler's `vexa-ts/compiler/editor/*` feature functions directly in-process and map the results to Monaco types.

The following services are wired this way:

- Completion, with keyword-only fallback
- Hover, including in-file member hover
- Signature help
- Definition, declaration, type definition, and implementation
- References, document highlights, rename, prepare-rename, and linked editing
- Document symbols, folding ranges, selection ranges, inlay hints, and code lenses
- Semantic tokens (`full` + `range`)
- Quick fixes / code actions via `vexa-ts/compiler/editor/codeActionsAggregate.ts`
- Diagnostics, via Monaco markers
- Document, range, and on-type formatting

The following services are not implemented in Monaco because the standalone editor has no public provider API for them:

- Call hierarchy
- Workspace symbol search

Cross-file features resolve against the browser-only virtual workspace in `website/src/assets/monaco/workspace.ts` instead of a real file system.

## Navigation Architecture

All navigation features (hover, definition, declaration, type definition, implementation, references, rename, highlight) share a common resolution pipeline:

- `resolveCursorTarget(analysis, line, character, program)` in `vexa-ts/compiler/editor/navigation.ts` provides the shared cursor-target resolution for local single-file features.
- `resolveHoverWithLocalFallback(context)` in `vexa-ts/compiler/editor/crossFileNavigation.ts` is the single unified hover entrypoint that handles import paths, member expressions, and local hover in one function.
- `resolveDefinitionWithLocalFallback(context)` in `vexa-ts/compiler/editor/crossFileNavigation.ts` is the single-location definition entrypoint covering import paths, import specifiers, member expressions, ambient symbols, and local definitions. `resolveDefinitionTargetsWithLocalFallback(context)` adds the direction-sensitive method-hierarchy targets used by Cmd/Ctrl-click.
- Shared ambient-module helpers (`detectAmbientExportEqualsName`, `findAmbientNamespaceBody`) live in `vexa-ts/compiler/editor/crossFileContext.ts` and are used by navigation, signature help, imported-declaration collection, and quick-fix import-suggestion paths alike.
- `findAmbientModuleReceiverCandidates(ast, receiverName)` in `vexa-ts/compiler/editor/crossFileContext.ts` finds the default/namespace import binding matching a member-expression receiver and returns the `node:`-stripped ambient module-name candidates; it is shared by definition navigation and signature help when resolving `obj.member` / `obj.member(...)` on a default- or namespace-imported module object.
- Shared function-type display formatters (`formatParameterLabel`, `formatFunctionTypeLabel`) live in `vexa-ts/compiler/editor/classResolver.ts` and are reused everywhere a parameter list or function-type signature is rendered as text.
