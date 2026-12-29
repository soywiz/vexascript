# Implicit method completion signatures

The hover and signature checks passed while the completion list still printed
the optional radius as required. Comparing the complete suggestion in the
installed extension revealed a second issue. A fresh `fil` in the Graphics
block picked the last declared overload in Go. TypeScript labeled the
overload set as a variable and printed the union of expanded signatures.

The shared `member-completions/implicit-method.input` places the cursor after
an existing call to the second overload. The next suggestion uses the first
declaration, keeping its alias. Actual calls continue to select their own
declaration. The fixture also tests a defaulted extension parameter and
excludes a private method that TypeScript used to suggest outside its class.

Adding question marks to the Go completion text alone would still have
expanded the parameter alias. The Go editor now formats parameter labels in
the counterpart of the TypeScript function type display module. It reads
the declaration for signature labels and keeps the existing inference rules
for ordinary variables. The installed extension test checks the exact
labels, call snippets and absence of additional import edits for all three
cases in the Pixi sample.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
