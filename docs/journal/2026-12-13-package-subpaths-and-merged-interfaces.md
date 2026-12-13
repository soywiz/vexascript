# Package subpaths and merged interfaces

The checked compiler build exposed missing LSP types that were valid in their installed declarations. For a package subpath without an exports entry, TypeScript selected the package's root declaration even when a declaration sibling existed. For a name declared as both a namespace and an interface, namespace values were selected when checking instance members.

Package subpaths now resolve through exports or a matching declaration file. Imported namespace values and interface instance members use their respective declarations. A local fixture compares the generated bundle, runtime output, and rejection messages using a package whose root and subpath deliberately give the same function different signatures.

The Go checker had erased the declarations behind parameters whose types resolved to object. It now retains the annotated type when resolving those references. It reports missing members of package interfaces whose shape can be resolved completely. Applying that check to all records also rejected valid typed array members and structural discriminants. Those paths keep their existing resolution rules.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
