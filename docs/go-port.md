# Go port

Use `pnpm differential --count 1000 --seed 100000` for the compiler probes.
Run `pnpm build`, build the Go CLI and set `VEXA_GO` to its path for
`pnpm differential --replay testFixtures/parity/compiler/regressions.json`.
This replays compiler cases and real stdio editor sessions. The
[validation notes](journal/2027-01-01-differential.md) explain the scope
and how to reproduce a new failure.

`ordering-operands-error` and `lsp-ordering-operands` check operator ranges,
operand labels, unions, integer enums, explicit unknowns and recovery from
missing types. `optional-alias-bundle` checks optional aliases followed by
multiline conditional types. `ordering-constraint-error` checks the invalid
type parameter separator. `lsp-call-actions` exercises both coded diagnostics
and complete fallback messages and rejects unrelated messages with a shared prefix.

Go indexes statement declarations in the lexical scope before visiting their
bodies. Both editors resolve operator references in `crossFileReferences`,
named re-exports in `crossFileContext` and local interface properties in
`crossFileTypeResolution`. Regenerate the native diagnostic catalog with
`pnpm diagnostics:assets` after changing wire codes or shared fallback patterns.

The `object-fields-invalid` and `object-fields-context` fixtures compare
diagnostic locations and labels for contextual object keys, including
overloads, nullable targets, finite records, computed names and spreads.
`lsp-object-field-diagnostics` checks the same document through edits that
introduce and then clear an unresolved shorthand and an extra key.

The test runners share the flags that take separate values. The
`test-flag-values` fixture exercises both argument forms and a separator.
`install-invalid-sections` uses a failing stub package manager to verify that
malformed dependency sections cannot cause an install.

The `imported-named-arguments` fixtures check execution with and without type
checking, diagnostics and the active parameter of an inherited constructor.
They cover renamed imports, unrelated modules exporting the same function
name, a local function shadowing an alias and a genuine overload set. Both
servers also distinguish a compound type containing `format$Model` from an
import of `format` in the `lsp-unused-imports` transcript.

Both checkers use the closest instance declaration to determine inherited
abstract requirements. The `class-inheritance` fixtures exercise class and
interface conformance, static overrides, the emitted program and diagnostic
ranges in both language servers. The `annotation-rest` cases distinguish
positional elements from a named array. The `imported-field-initializers`
case exercises generic constructor results from a TypeScript dependency.

The two `compiler/syntax` trees now have matching source file names. Shared
parser cases cover contextual import and export keywords, expression statements
starting with `import`, ordinary methods named `operator` and annotation
parameters. The `module-cycle` CLI cases check both entry orders, a renamed
function, a missing member on the returned type and implicit VexaScript exports.

The TypeScript implementation in `vexa-ts/` powers the `vexa` CLI and browser integrations. The native implementation in `vexa-go/` powers the `vexa-go` CLI and the default VS Code language server. Set `vexa.lsp.backend` to `typescript` to switch the editor to the TypeScript server.

Use the [paired source paths](file.structure.md#comparing-the-two-implementations) to compare a feature across backends. Both trees separate editor providers in `compiler/editor/` from transport and request handling in `compiler/lsp/`. Directory alignment describes how to find the code. The shared fixtures measure behavior.

| Area | Go support in this checkpoint |
| --- | --- |
| CLI metadata | Version, help for all CLI commands, and editor syntax output |
| Lexer | VexaScript and TypeScript modes, lexical errors, templates, JSX tokens, and UTF-16 source positions |
| Compiler | Single-file parsing, primitive type analysis and JavaScript emission for variables, functions, arithmetic, calls, arrays, comprehensions, destructuring, object literals, range loops, classes, namespaces, enums, structural match patterns, JSX and basic control flow. Includes source maps, local-module bundles, JSON and text assets, directory builds, and Node or Deno execution |
| LSP | Shared transcripts cover project completions, hover, signatures, diagnostics, cross-file navigation and rename, semantic tokens, inlay hints, document features, formatting and code actions |
| MCP | Shared transcripts exercise all seven tools, including project analysis, cross-file references and applied rename edits |
| JavaScript self-hosting | The TypeScript implementation, native Go CLI and independent esbuild seed reach the same byte-stable JavaScript fixed point |
| Native Go bootstrap of the TypeScript compiler sources | The first Go bundle is byte-identical to the TypeScript bundle. Go builds an executable compiler that can rebuild itself, compile the smoke sample and generate Monaco syntax |
| Checked compiler builds | Both checkers compile the full compiler source graph without diagnostics and emit the same bundle as the unchecked build |
| Completion parity | The eight explicit sample positions have matching LSP items, including Drizzle column details and order. In the Pixi Graphics block the receiver methods match in full. Property names, order and insertion agree. Some property type labels and the unfiltered global lists still differ. |

The Go CLI can format programs supported by its parser, including nested template literals, run simple VexaScript test files through Node, and serve a local-module project with static assets and dependency-aware live reload. The runtime corpus has 33 portable cases. Both compilers pass all 33 runtime cases, and both CLIs run the repository smoke sample and forty-two additional console samples. The runtime corpus covers comprehensions, destructuring, constructors, enums, bigint arithmetic, optional-chain assignments, extensions, operator overloads, receiver lambdas and structural match patterns.

The shared development server fixtures check bundle timing logs, the explicit bundle path, static and mapped routes, browser launch, and live reload. They compare the served JavaScript before and after a file update and exercise serving with and without type checking. The port fallback fixture reserves the requested port and checks the page and bundle on the replacement port.

JSX emission supports component references, fragments, attribute spreads and JSX control blocks. The Go CLI resolves explicit factory options from project configuration and accepts command-line overrides on builds and serves.

The shared local navigation corpus verifies hover, definitions, references, and rename edits in open files. It covers documentation parameter links, JSX props with destructured bindings, annotation and enum names, and explicit property references.

The document-symbol fixture covers exported declarations and both accessors of a compound property. Workspace symbols use the same source files as the TypeScript tests.

The [operator navigation checks](journal/2026-12-30-cascade-and-operator-navigation.md) cover a second definition request after selecting an operator declaration, unsaved method overrides and inferred return types at local and imported operator uses. The pipeline fixtures also check that a cascade ending in a call passes its original receiver to the next stage.

The [extension reference checks](journal/2026-12-30-extension-references.md) start from a declaration, a named import, a receiver block, a cascade and an ordinary member access. Both servers distinguish same-named extensions by receiver and source, include unsaved calls and keep inherited package properties separate from extensions.

Cross-file navigation fixtures compare imported class properties, renamed uses, definition locations in ambient modules and hover text from documented fields and instantiated interface methods. They also compare named argument targets, base constructor calls, imported operators, inherited extension properties and definitions in the embedded ECMAScript and DOM declarations. Both language servers resolve inline package types to their declarations and show the selected member path on hover. Shared transcripts cover namespace members, default declarations, and re-exports through declaration barrels.

Both language servers highlight JSX component names, recover highlighting after a missing JSX closing tag, and classify constructor properties and destructured binding keys. The diagnostic transcript checks that incomplete declarations and JSX retain parser ranges and subsequent semantic results. It also compares switch headers, standard global call signatures, generic base types, operator errors and unused imports. Shared semantic-token transcripts check full and range results, TypeScript ambient declarations, and deprecated methods from the current file, base interfaces, and package declaration files.

Shared member completion requests cover ECMAScript interface members, arrays, enum members, namespace exports, and generic class members. They also compare callable snippets, extension shadowing, and edits that replace a member access with an operator.

The `lsp-primitive-members` transcript checks diagnostics, completion snippets, hover documentation and declaration ranges for `symbol` properties and methods and for unions of literals sharing the same boxed interface.

Shared contextual completion requests cover narrowed bindings, Promise executor parameters, named constructor arguments, template interpolation, DOM inheritance, and chained array callbacks. The editor preserves symbol ranking while recovering incomplete expressions and declaration names.

Projects that load the DOM library share typed completions for `document`, optional and non-null query selector calls, and nullable DOM members. Project fixtures also compare namespace exports, structural aliases, class and interface merges, and inherited static members from local files and installed packages.

The project completion fixtures also verify package auto-imports, local extension imports and suggestions, and JSX event parameter types derived from installed declarations. Constructor arguments can suggest string literal values from contextual object fields reached through package re-exports.

Shared package fixtures check inherited `this`, generic call signatures with optional trailing parameters, mapped properties, and completion order across multiple bases. A watched Go language server reuses the latest member list while editing only its identifier. It resolves diagnostics on the current document and invalidates the list on dependency edits and workspace refreshes. The two servers return the same nine completion items at `users.` in `samples/drizzle/main.vx`.

The `lsp-receiver-calls` transcript checks that hover and signature help retain the selected method's parameter alias, optional markers and documentation. It also checks a method inherited through two different specializations of the same generic base class. The [editor measurements](journal/2026-12-29-receiver-display-and-projection.md) describe the tested positions and the cost of Zod edits.

Contextual object fixtures compare property suggestions, string and numeric literals, enum members and mixed unions. They cover local and ambient parameter declarations, mapped object types, narrowed comparisons and member assignments. Ambient import fixtures compare optional parameters and documentation in callable suggestions.

The `lsp-literal-contexts` transcript also covers same-name bindings, bracket access, reversed comparisons, writes to narrowed variables, generic aliases, open primitive domains and escaping inside both kinds of quotes.

Auto-import fixtures cover configured ambient modules, merging named imports and inserting separate imports alongside a namespace import. The shared requests also verify member and property-reference completions on classes imported from workspace source files.

Shared CLI cases compare missing entrypoints, help for unknown topics, packed run arguments, and the language server exit status when its standard input closes.

The CLI and editor recognize supported Node built-in module names in both implementations. Editor diagnostics use configured declarations when available. The shared transcript covers bare and prefixed runtime imports without typings and an unknown prefixed module.

Shared asset navigation cases verify property types and key locations in JSON imports, documented string methods on text imports, and definitions of imported values referenced by `typeof` aliases. Both implementations resolve names from project `globalSymbols` files. Shared cases check the output of `build`, `bundle` and `run`, including the `assume` setting and navigation to a global declaration. Bundle fixtures also import the same JSON file as a parsed object and as raw text through `?text`, in checked and transpile-only builds with local TypeScript and JavaScript dependencies.

Shared LSP requests compare JSX opening and attribute completions. They cover unfinished tags, local components and intrinsic elements from ambient declarations, prefix filtering, and attribute insertion snippets.

The Go LSP provides pull diagnostics with document versions, reference highlights, linked editing, folding ranges and selection ranges. Document diagnostics include missing modules and named exports. Workspace diagnostics report unresolved named imports across open documents and prefer unsaved source over disk. It also supports document range formatting and type definition through the local declaration resolver. Inlay hints cover locally inferred variable and return types, default parameter types, and parameter names for local calls and constructors. Semantic tokens support full and range requests with the shared legend, core syntax and symbol categories, and regular expression token parts. The local call hierarchy lists incoming and outgoing calls. Reference code lenses show local reference counts when enabled in the initialization options. The shared LSP fixtures verify editing and diagnostic responses before and after changes. Class member completion uses resolved local declarations, supports inheritance and recovers after an unfinished member access.

The shared inlay hint corpus requests hints immediately after opening each document. It covers imported constructors, exported declarations, receiver methods, generic callbacks and defaults, DOM overloads, Promise chains, tuple results and aliases preserved after automatic awaiting. Separate requests cover disabling either category. Both providers abbreviate large unions, generic types and records for inline display. The abbreviations only affect hints. To compare the annotations visible in VS Code, run the [extension host checks](../plugins/vscode/README.md#test-completions-and-diagnostics-in-vs-code) with `VEXA_HINTS_ONLY=1` for each backend.

The `lsp-member-documentation` transcript checks method selection across hover, signature help, definition and semantic tokens. It covers both declaration orders, local interfaces and a class from package typings. It checks the deprecated modifier on fields and primary constructor properties, excludes prose mentions and unrelated receivers, and edits the tag without reopening the document. These checks cover overloads distinguished by numeric and string parameters. They do not establish parity for every generic overload.

Shared LSP transcripts exercise method implementations and go-to-definition for class overrides and interface methods, including named imports. Shared MCP transcripts exercise all seven advertised tools, validate their schemas, and verify that per-request roots scope reference searches and applied renames.

Shared navigation fixtures check named type references and interface renames across files. The Go and TypeScript editors resolve qualified names and default imports inside type annotations, show multiline aliases, and navigate built-in annotations to the shared VexaScript declarations. The member fixtures cover inherited methods, property references, cross-file references, and the specialized types of generic fields.

Both LSP servers suggest the same keywords when a document is unavailable and complete local and built-in annotations after `@`. Shared transcripts verify prefix filtering and whether an annotation completion inserts an argument snippet.

Shared import quick-fix requests cover competing workspace declarations, merging named imports, placing type-only imports alongside namespace imports, and suppressing an already imported name.

When running a VexaScript program with Node, the compiler resolves installed packages and local JavaScript modules using Node's resolver from the importing file. The Go bundler also includes local TypeScript, JavaScript and installed packages. Shared fixtures compare the resulting bundles byte for byte and run them in Node. Package-aware type analysis and broader resolution rules remain in progress.

The Go parser accepts type aliases, interfaces, generic calls and asynchronous arrow functions. Compilation erases type declarations and call type arguments, resolves simple aliases for local type checking, and includes type declarations in document symbols.

The Go CLI handles C-style loops, typed brace lambdas, exceptions, and deferred expressions. Shared fixtures compare the syntax tree, generated JavaScript, source map and execution order.

Both implementations use the ECMAScript declarations in `vexa-ts/compiler/runtime/es2025.d.ts`. Go uses these declarations to recognize runtime globals and lower constructor-only calls with `new`.

Go reads the shared definitions of `Partial`, `Required` and `Readonly`. The mapped-type fixtures cover inherited property modifiers, modifier removal, and diagnostic ranges for writes to readonly properties.

Class analysis resolves unqualified static references and accepts getters and ambient class declarations. Ambient declarations make external constructors visible to analysis and emit no runtime class. The Go emitter also handles method declarations in object literals.

Command help is recorded in `shared/command-help/` and verified against both CLIs, including the `help <command>` and `-h` forms.

Both emitters expand the runtime and platform detection functions with shared JavaScript expressions. The shared fixtures also exercise overloaded compound assignments, implicit extension calls, renamed exports, delegated object shorthand, and warnings from integer literal division.

Both compilers emit Deno FFI wrappers for `@FFILibrary` and `@FFIStruct` declarations. Shared fixtures exercise annotation diagnostics, exported bindings, symbol renames, nonblocking calls, constructor defaults, union overlays, buffer arguments and the JavaScript adapter fallback. The pointer and library-loading runtime is shared.

The Go compiler emits `sync` callables as asynchronous JavaScript, inserts `await` for known Promise-producing expressions and preserves Promises passed through `go`. The analyzer uses annotated and asynchronous local imports and recognizes Promise signatures in installed Node declarations.

## Native distribution

`pnpm build:go` builds the host CLI in `vexa-go/dist/<platform>-<arch>/vexa`
(`vexa.exe` on Windows). The target identifiers use Node platform and CPU
names. `pnpm build:go:all` cross-compiles all the targets below with cgo
disabled. The Linux binaries work with both glibc and musl.

| Platform | npm | Universal VSIX |
| --- | --- | --- |
| macOS | x64, arm64 | x64, arm64 |
| Windows | x64, arm64, ia32 | x64, arm64 |
| Linux | x64, arm64, armv7, ia32 | x64, arm64, armv7 |
| FreeBSD | x64, arm64 | TypeScript fallback |

Run `pnpm run package` to build the release archives under `packages/`.
The root tarball keeps `vexa` and the Vite entry point. Its `vexa-go` launcher
checks the name and version of `@soywiz/vexascript-<platform>-<arch>`.
The release manifest pins these optional packages to the root version.
Generating it at packaging time lets developers use the frozen lockfile
before the next version exists on npm. A plain `pnpm pack` builds the
TypeScript development package.

Use the staging workflow for releases. It tests the packed CLI and the
universal extension before attaching the archives and checksums to the draft.
The npm job publishes the platform packages first. For initial publication,
the npm account needs permission to create public packages in the `@soywiz`
scope. Configure trusted publishing per package or provide a suitable
`NPM_TOKEN`. Retries accept an existing version only if its integrity matches.

## Local verification

```sh
pnpm install --frozen-lockfile
go test ./...
go build -o dist/vexa-go ./vexa-go/cli
go build -o dist/vexa-esbuild-bootstrap ./vexa-go/cli/bootstrap
VEXA_GO=dist/vexa-go pnpm parity
VEXA_GO=dist/vexa-go pnpm test
pnpm self-host:ci --go dist/vexa-go --esbuild-bootstrap dist/vexa-esbuild-bootstrap --require-native-bootstrap --report /tmp/vexa-timings.md
```

Add a portable test to `testFixtures/parity/cases.json` with source and expected output files. The sample suite reuses console fixtures from `samples/` for the Go entries listed in `testFixtures/parity/samples.json`. Cases that write files run in a fresh directory, and the test checks the contents of the resulting files. The runner normalizes compilation timing values and temporary paths. CLI fixtures use a single isolated build of the TypeScript distribution and compare its output with the native Go executable. An LSP initialization fixture compares the complete advertised capabilities.

The shared lexer corpus contains 58 inputs with exact token streams or lexical errors. Each implementation runs the corpus through its own tokenizer, including TypeScript and JSX lexer options, comment ranges, Unicode escapes and template interpolation.

The shared parser corpus contains 230 inputs with complete AST snapshots. It covers statements, expressions, full programs and TypeScript declarations. The expression inputs place each expression in a variable initializer so both parsers exercise their regular file entrypoints.

The standalone semantic corpus uses cases from the existing analysis tests. Both analyzers check the same source with the JSX options in `testFixtures/parity/semantics/jsx.json` and compare diagnostic messages and starting positions. The TypeScript tests also read these inputs when asserting resolved symbols, inferred types, and other analysis details.

The shared emitter and foreign interface fixtures reuse the inputs from 88 of the 90 standalone transpiler tests. They compare the emitted code, source maps, diagnostics, target modes, dependency resolution and configured JSX output. The two remaining tests inspect timing callbacks and internal source-map suppression. TypeScript retains its original assertions for those internal details.

Go now emits constructor-only DOM globals according to the shared ambient declarations, preserves private class member names in the TypeScript AST and JavaScript, and bundles the configured classic Preact factories when the project selects its JSX runtime.

Both formatters run the 95 original formatter cases as shared fixtures with exact formatted output. The corpus includes named imports, declarations, doc comments, optional parameters, comparisons and ranges, comprehensions, match patterns, control flow, templates, JSX text, brace lambdas, and numeric literals. Go also formats tokenizable source after a parser error, including incomplete declarations.

The [local timing report](compilation-timings.md) compares VexaScript's TypeScript and Go implementations with the official TypeScript 6 and 7 compilers. The VexaScript compiler rows use the same entrypoint. It includes the complete TypeScript compiler source graph. The checked row uses both VexaScript checkers and requires zero diagnostics. Both compiler implementations must emit the same bundle in both modes. CI publishes the table in the job summary and the `self-host-timings` artifact. The Collections and Hello World rows use the median of five fresh CLI processes and compare bundles byte for byte across implementations and modes. The self-hosting section records the fixed-point checks.

In `--transpile-only` mode, Go skips semantic validation while collecting the type and binding information that JavaScript emission needs. The shared fixture checks that the default mode rejects a type mismatch and that transpile-only mode still lowers an overloaded operator and runs the emitted bundle.

The native Go CLI parses and emits TypeScript inputs with the Go compiler. The esbuild seed uses its own executable. CI requires the Go-generated compiler to rebuild itself, checks the regenerated output against the TypeScript fixed point, and compares the first Go bundle with the TypeScript bundle byte for byte.

The Go bundle graph follows literal dynamic imports and resolves bare local modules relative to the configured `compilerOptions.baseUrl`. The shared TypeScript project fixture covers both import forms, an asynchronous class override, explicit TypeScript exports and execution of the resulting bundle.

Checked bundles resolve inline generic import annotations such as `import("./model.types").Options<string>` and types from installed packages. Shared fixtures compare compatible and incompatible arguments, and the workspace fixture confirms that the import does not execute its type-only module. A separate `typeof import(...)` fixture checks that both compilers retain the literal type of a nested property and erase the value query.

Array literal spreads use the types of the iterable elements. Shared checked bundle cases cover array and set spreads and compare diagnostics for incompatible array arguments.

Both CLIs bundle literal dynamic imports of local VexaScript files and check the imported source in checked mode. Shared fixtures compare the emitted bundle and lazy execution, reject a type error in a lazily loaded dependency, and cover `import.meta.url` and hoisted function declarations.

The Go parser retains arrow return annotations, predicates and indexed access types in the AST. The shared TypeScript fixture verifies these forms alongside readonly arrays, contextual keywords and `do ... while` loops. The bundle erases the type syntax and preserves the loop's execution order.

The Go parser and bundler handle named, namespace, wildcard and type-only re-exports, default expressions and `const enum` declarations. The shared module fixture exercises the emitted bundle and confirms that a type-only dependency is skipped.

The Go parser accepts mapped types, `satisfies` checks, abstract and generic class declarations, and optional, definite-assignment and declared class fields. Shared fixtures verify their AST, JavaScript output and primitive mismatch diagnostics. They also verify that `switch` preserves fallthrough.

The Go compiler accepts generic functions and methods with constraints, ambient signatures, generator declarations and TypeScript non-null member access. The shared fixtures check declaration erasure and executable bundles containing function-type predicates and contextual identifiers.

Both compilers parse ambient `val` declarations and normalize array shorthand receivers on extension methods and properties. Shared fixtures compare their ASTs and run the resulting JavaScript for the extensions. Class signatures without bodies and surplus heritage clauses parse successfully and produce matching semantic diagnostics when checks are enabled.

Comma-separated variable declarations share the same AST and checked bundle output. Fixtures cover multiple exported variables, destructuring, loop initializers, delegated variables, and diagnostics for a later declaration in the list.

Both checkers resolve the standard array predicate overloads from their declarations. Shared cases check inline and named predicates for filtering and finding elements, and verify diagnostics for invalid predicate bodies and member access.

Both checkers validate returned arrays and tuples of primitive values. Shared cases compare element type mismatches, readonly arrays returned where a mutable array is required, and the diagnostic for passing or returning `null` where an optional type permits `undefined`.

Default parameter initializers can use earlier parameters. The shared checked bundles exercise functions and methods and compare diagnostics for an incompatible argument, an undefined name, and a reference to a later parameter.

Optional parameters accept values typed as a compatible union with `undefined`. A shared fixture also checks parenthesized optional annotations in calls to methods declared later in the same class. Shared fixtures also cover class inheritance, passing mutable arrays to read-only parameters, boolean literal assertions and the diagnostic labels for incompatible optional arguments.

Enum fixtures verify short-circuit checks of optional receiver values, wrapper formatting for statically imported TypeScript modules, computed indexing after a named import, initializer type checks, and diagnostics for missing members. An omitted initializer is checked against the previous member's numeric constant value.

Both compilers use `compilerOptions.types` to load ambient global declarations, follow triple-slash path references, and respect an empty VexaScript override of the TypeScript configuration. Shared fixtures check global property types and the visibility of declarations inside an ambient module.

The Go bundler resolves installed packages in the pnpm virtual store, deduplicates modules by physical path, and recognizes bare Node builtins. The shared fixture also covers TypeScript import types, callable interfaces, methods in object types, delegated generator yields and `import.meta`.

The Go compiler emits delegated variables backed by simple getter functions and objects with a value property. It forwards locally declared interface properties and methods through class delegates. Shared fixtures compare the parsed structure and the executable JavaScript bundle.

The Go compiler resolves named constructors from installed package declarations, including class exports forwarded through declaration barrels. It uses that information on VexaScript builds, bundles and runs. The Box2D console sample and a separate package fixture exercise constructor calls and ordinary function calls together.

Shared fixtures cover annotation declarations, `@JsName` and `@JsInline` for local bindings, class init blocks, function expressions, named arguments for local callables, and receiver chains. The native compiler produces the same syntax tree and JavaScript for the fixture.

The Go compiler parses labeled statements and jumps, comma-separated loop updates, and computed indexes with multiple arguments. Shared fixtures verify index getter and setter overloads, including rest parameters, and the execution order of labeled loops.

Generic constructor fixtures verify inference from actual array elements and contextual checks from the expected instance type. Loop iterators retain the declaration scope of element types imported through generic or union types. The shared cases exercise assertions on an imported union, inherited generic fields matched against object types, and nullable contextual callback results.

The Go compiler preserves local class member types across imports, selects overloads for functions with multiple VexaScript implementations, and emits tuple delegates returned directly by local functions. The shared module fixture exercises overloaded imports, imported class operators and static members, tuple updates, and indexed extension calls on property references.

The Go compiler resolves type aliases and interfaces imported from local source files without adding type-only modules to the JavaScript bundle. Shared fixtures cover literal unions, generic tuple aliases, array element inference in conditional aliases, and a type mismatch reported through an imported alias. The Syntax Tour sample runs with semantic checks enabled.

Named package type imports follow declaration entrypoints and re-exports, including local bindings imported by a declaration barrel. The package fixture verifies generic tuple aliases, aliases referenced by the tuple elements, and literal unions. Both CLIs produce the same bundle for accepted values and matching diagnostics for rejected values.

Qualified package aliases resolve through namespace exports and retain access to imports in the declaring module. Shared package fixtures exercise qualified generic tuples, namespace bindings exported through a declaration barrel, and a type re-exported by a VexaScript source file. Both checkers use the same diagnostic names for aliases reached through those namespaces and expand explicitly specialized aliases for comparison.

The TypeScript declaration parser accepts ambient variables, generic parameter modifiers, construct signatures, symbol keys and template literal types. Shared parser fixtures check their ASTs, including indexed interface members and constrained tuple inference. A CLI fixture checks that ambient declarations are erased from the bundle.

Shared parser cases cover statement separators after blocks, leading brackets on a new line, debugger and `with` statements, bodyless VexaScript classes, and TypeScript contextual identifiers. Go also parses ambient interfaces, external modules and global augmentations.

Go evaluates `typeof` queries of named values and their typed properties, indexed access in tuples and structural object types, and conditional aliases that test a structural constraint. The shared type-query cases compare successful emission, execution and diagnostics for the evaluated types.

Imports that share a name between a value and a type alias preserve both meanings. The shared fixtures derive a literal union from a constant object's properties and compare checked bundles and assignment diagnostics after renaming the import. They also cover an alias declared before the value and a named export list.

Imported aliases can query local and imported values in their source modules. Go analyzes type-only modules and their dependencies on demand and keeps them outside the runtime bundle. The shared fixture infers a property type from a transitive dependency, applies the same generic alias twice with distinct arguments, and compares the resulting diagnostics and output.

Indexed access and structural conditional constraints follow local and imported interface properties, including inherited properties and generic defaults. A shared package fixture verifies chained access through a generic interface and compares the resulting diagnostics and bundle.

Generic call results retain the lexical context of their return types across module imports. Go uses that context to resolve properties in expressions, `typeof` queries and conditional aliases. The shared fixture projects a property type from an installed package's generic result and checks it in another VexaScript file.

Generic calls use explicit type arguments, default types, or types inferred from call arguments. Go resolves annotated return types for local functions and functions found through installed package declarations. Shared cases check primitive, array and object inference, including a `typeof` diagnostic that depends on the inferred return type.

Go follows methods inherited from package interfaces. A shared package fixture checks a non-generic factory, a method returning `this`, a generic wrapper around `this`, and a method whose return type comes from an inherited type parameter. Both CLIs verify the emitted bundle and a diagnostic derived from the runtime value's static type.

Go preserves types of inferred object fields across generic calls and evaluates finite `keyof` domains, mapped properties, and conditional key remapping. The native parser reads generic function types in declaration files. The shared Zod console sample runs with semantic checks enabled.

Both parsers handle trailing brace lambdas on constructor calls and call arguments marked `sync` or `async`. The shared fixture compares the AST, emitted bundle and execution results, including the parenthesized form.

Parenthesized brace lambdas can return strings or arrays and declare object or array binding parameters. Their shared fixture checks the AST and executes the same JavaScript from both compilers.

Both LSPs return edits for removing an empty class body, using function body shorthand, moving a brace lambda outside call parentheses, and adding or removing an unambiguous `this.` qualifier. The shared protocol fixture checks edits and member shadowing.

Both compilers emit executable output with missing-`override` warnings. The shared LSP transcript checks warnings for imported class and interface members, insertion of the modifier, and the diagnostic update after the edit.

Shared interface contract fixtures check missing members, method parameter optionality, default `void` return types, and inherited generic member signatures. The LSP transcript compares edits for inserting missing methods and fields and replacing a method signature from an imported interface.

Both compilers check reads of uninitialized `var` bindings and class fields. Shared cases exercise constructor branches, `init` blocks, and unchecked `var!` declarations. The LSP transcript verifies the `var!` quick fix and revised diagnostics, including UTF-16 offsets after a non-ASCII character.

Both LSPs return the same decorations for explicit awaits, implicit awaits in `sync` bodies, and asynchronous iteration. The shared cases cover ranges, chained calls, one decoration per line, and a Promise inferred in an imported function. Both compilers emit and execute the same implicit `for await` loop over an async generator.

Both compilers emit matching JavaScript for the shared control-flow expression cases. These cover short-circuit returns and throws, loop `break` and `continue`, nullable guards, and value-producing `if` branches used in declarations and calls.

Both language servers use the 22 existing `if` and `match` conversion cases as shared fixtures. These cover edits in statement and expression positions, guard sequences, and cases where the action is unavailable. The shared LSP transcript checks both directions, and executable bundle fixtures check the resulting expressions alongside match arms with block bodies.

Shared structural pattern fixtures compare the lowered AST, checked JavaScript, and runtime output for array holes and rest wildcards, object keys, typed bindings, regular expressions, and subjects evaluated once. An invalid-pattern fixture preserves the recovered AST and compares diagnostic ranges for unsupported matcher features.

The shared `test` command fixtures cover recursive discovery, ignored directories, duplicate paths, explicit Node imports, test name filtering, and custom reporters. The two CLIs share test type declarations and preserve source line offsets, including in compile diagnostics and a failed runtime assertion.

The shared call fixtures compare arity and argument type diagnostics for local functions and methods, including named and rest arguments and a method on a generic class with an explicit type argument. The `test` command uses the same argument checking for its assertion helper.

Go checks return values and missing return paths in functions and methods with explicit primitive result types. Nested mismatch messages use source token spelling, and CLI diagnostics highlight the first token of the reported expression or statement. The shared fixtures include synchronous and asynchronous return contracts.

The shared literal and conditional type cases cover signed numeric literal unions and inference from arrays, named generic wrappers and function return types. Both CLIs verify the AST, emitted bundle, runtime output and type mismatch diagnostics.

Both CLIs install missing runtime dependencies from the nearest package manifest before bundling, running or serving a project. The shared fixtures verify npm and pnpm selection, package order, skipped installed packages, and installer errors without downloading packages.

The shared import mapping fixtures cover an extensionless source target, an explicit text import, a dependency resolved relative to `baseUrl`, and an imported return type. The language servers check that the alias resolves to its definition without a missing-module diagnostic.

The shared MCP error transcript verifies request handling for invalid argument containers, integral JSON coordinates, and missing coordinates.

LSP and MCP resolve references and rename edits for named imports from local VexaScript files. The LSP uses the live text of open documents when available. The MCP fixture applies a rename across two files and verifies the returned edit and both resulting files.

On-type formatting handles indentation after a newline or closing brace and inserts a closing JSX tag when appropriate. The shared LSP transcript exercises both the standard request for an open document and the custom request with supplied text.

The shared MCP transcript compares 22 requests and the files modified by rename. Both language servers validate proposed rename identifiers, and both navigate to members declared in transitive packages through re-exports and inferred property types.

Both editors offer the explicit return type, string template and invalid character literal quick fixes. Shared transcripts verify inferred unions and Promise types, template interpolation boundaries, and repairs at UTF-16 source ranges.

Shared declaration-keyword cases cover configured spellings, class and interface methods, and immutable suggestions for bindings that are never reassigned. Shared import cases compare unused-binding diagnostics and edits, including aliases, nested type references, shadowed bindings and re-exports.

Shared call quick fixes verify declaration edits for too many arguments, argument type mismatches, and required JSX props. Shared member-creation requests compare the inferred field type and edit placement in local and imported class declarations.

The shared type-edit cases verify the original field type shown in the action, including imported and specialized inherited declarations. Shared optional comparison cases verify that enum and nullish comparisons narrow a receiver in the branches where its optional access succeeds.

The shared document corpus compares reference highlights, code lenses, call hierarchy, folding, selection and document formatting. Shared quick fixes check operator and getter shorthand, class bodies, async and sync trailing lambdas, and explicit receiver edits. Both compilers verify lexical bindings inside function expressions and arrows, including variables used within and outside a loop.

Shared project diagnostic transcripts exercise 28 projects, including local declarations, installed packages, ambient module re-exports, imported member calls and inherited generic arguments.

Shared extension precedence cases compare member types, definitions, references, signature help and cascade assignments. The checked bundle fixture verifies that both compilers call the imported getter, setter and method when their names match class members.

Shared checked builds compare declared package subpaths with adjacent declaration files and re-exports. The successful bundle uses a namespace factory and a merged interface instance. The rejected bundle verifies that instance types exclude namespace functions and that subpath members do not come from the root package declaration.

Shared JSX editor requests compare intrinsic tag and attribute navigation, event parameter member definitions, opening and closing component names, and property completion and navigation for mapped style types. Both editors use declarations from the project and its dependencies.

The shared control-flow fixtures compare type narrowing after calls that return never, required return paths and nested switch statements. A guard that calls a regular function still leaves the nullable branch reachable.

The `guarded-initialization/member` cases check optional property writes, resets, shadowed receivers and parent replacement. The `lsp-guarded-nullable-write` transcript also checks definition and hover on the declared interface field after a guard, a direct write and a coalescing assignment.

Shared compiler and LSP fixtures verify transitive declaration lookup through the project base URL. Both implementations also check forward calls with readonly array parameters, nested array dimensions and parenthesized optional annotations.

Shared checked bundles verify lexical captures of later declarations in imported TypeScript files and array assignment when a package augments the global array interfaces. VexaScript fixtures retain the local declaration order checks.

Shared fixtures check inherited fields through two local type re-exports, package namespace values merged with type aliases, and contextual callback types from generic callable interfaces. Both CLIs compare the emitted JavaScript and the invalid assignments from those declarations.

Shared checks verify primitive `typeof` guards and preserve declaration types when a variable or parameter destructures an imported package type. The executable fixtures cover compound conditions and callbacks reached through renamed and nested bindings.

Shared constructor fixtures verify default constructor forwarding through two subclasses of a generic TypeScript base. The member definition transcript checks seven workspace and package cases, including fields declared in an imported object alias, extension members, and declarations reached through an export-star barrel.
