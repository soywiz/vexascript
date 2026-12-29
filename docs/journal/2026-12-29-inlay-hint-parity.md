# First-request inlay hints in Go and TypeScript

## What hid the differences

The TypeScript handler only looked in the analysis cache. Immediately after opening each of the twelve benchmark files, the first protocol request returned an empty list. A diagnostic request made the next one succeed. The shared transcript had requested hover beyond the end of the document before each inlay request. The extension host benchmark also retried empty responses. Both hid the fault. The handler now awaits the normal request session and checks the document identity and version before and after creating the response.

The shared transcript asks for hints directly after opening each of 22 documents. The extension test waits for document symbols to confirm registration, takes the first response and compares it with another 800 ms later. This checks what VS Code receives. The protocol transcript separately covers a cold analysis session. Run the extension check on untouched files to distinguish real transient diagnostics from errors deliberately introduced in the completion benchmark.

The exported class fixture originally multiplied an `int` by a `number` and passed a `number` to an `int` parameter. Both CLIs reported the same two errors as the editor. Using `number` throughout the fixture made it suitable for a clean edit and undo. The transcript now checks both updates. In VS Code wait for the buffer to return to the saved text after the undo command, since that command can resolve before the document changes.

## Matching the implementations

The old TypeScript statement and expression walkers skipped exported classes. The two editor modules now follow the same traversal order. Visit declarations on entry, descend through the syntax tree once and add argument labels on exit. Skip inline function bodies and annotation metadata, process grouped declarations once and resolve parameter names only for visible positional arguments. Keep constructor names, generic instantiations and receiver types in the existing analysis and signature resolvers on each side.

Parsing a printed overload list as a union dropped nullable results. Use the checked expression type and preserve a declared alias when unwrapping an automatically awaited result. Large structural expansions in Drizzle and Question Kingdom could exceed a thousand characters. Both renderers use a short inline preview. Agreement on that preview does not establish equality of every nested member.

## Regression risks

- Applying class defaults before argument inference forced a numeric constructor argument to the default string type. Applying every structural argument in preference to a compatible named default lost the declared renderer type. Exercise both cases.
- In Go, a generic callback returned by another call needs its own parameter scope. Filling every unresolved receiver parameter with `unknown` also changed the types from `flat` and `map` in the checked compiler. Keep this fallback local to callback results within generic return types. Checking a single editor file missed the failure. The complete checked compiler entry reproduced it.
- The inherited method behind Pixi's child lookup lost interface augmentations when the declaring class came from another file. Carry the class owner through the hierarchy. Looking up the same method name in unrelated packages would give ambiguous results.
- Keeping ambient declarations after a TypeScript require alias exposed a missing re-export through a namespace and a typed value in Node declarations. Following the actual export assignment restored both argument labels and the Node sample's `join` import.
- Repeatedly expanding a recursive conditional during the last indexed-access fallback grew an intermediate tRPC type to tens of thousands of characters. Keep direct declaration projection first and limit only the growing fallback.
- A function-local position alias produced one extra blank line in the first TypeScript bundle and was invisible to its checker. Reusing the lexer's `SourcePosition` removed the alias. The three later fixed points had already matched, so compare the first native bundle too.

## Extension host

The quoted-field workspace exposed two missing parameter names in Go. An imported function can declare parameter names even when the return type is inferred. Reuse the declaration lookup for imported functions and classes. The workspace also showed a failed configuration notification in the extension log during each restart. The VS Code client now synchronizes only settings the server consumes and reads the current values on each start. The switch test disables type hints before each restart and compares the remaining parameter hints before restoring both categories.

Compare the two reports from the [VS Code checks](../../plugins/vscode/README.md#test-completions-and-diagnostics-in-vs-code) by sample, including each annotation's position, kind and text. Ignore elapsed time when comparing the results. The following command also checks for incomplete reports.

```sh
jq -es 'def hints: [.results[] | {sample, annotations}];
  length == 2 and (.[0].results | length) == 12 and
  ([.[].backend] | sort) == ["go","typescript"] and
  (.[0] | hints) == (.[1] | hints)' go.json typescript.json
```

## Results

The original twelve files had 225 Go hints and 153 TypeScript hints after warming analysis. The installed universal VSIX returned 291 hints on each backend. Both the first and repeated responses agreed on every label, position and kind. The two stdio servers also returned the same array order. An additional VS Code run inserted a string declaration in memory in each file, extended the requested range to include the new line, verified the single new hint and undid the edit. All 24 runs restored the original hints without an error diagnostic. Reusing the pre-edit range initially excluded the added line in both backends.

The native Go, TypeScript and independent esbuild bootstrap routes reached the same fixed point `2363e4b3190ec3cc74bbda05f449eaa883e97df8ed97b3a8d0285f90d91c01a6`. Both checkers reported zero diagnostics. Only macOS arm64 was exercised at runtime.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
