# Legacy decorator metadata and enum constants

Compiled the same class with TypeScript 6.0.3 in strict classic decorator
mode and both VexaScript backends. A small `Reflect.metadata` recorder
made the arguments observable independently of helper names. The old
emitters treated a local alias as a possible runtime name, so `type Id = string`
reflected `Object`. Resolving every alias to a constructor would be wrong too.
TypeScript emits `Store` for a direct `Store` parameter but `Object` for
`type Data = Store`. The resolver follows local aliases for primitive and
structural categories, stops recursive references, and checks class parameter
shadowing. Literal enums contribute their primitive constructor when homogeneous.

Emitting an empty `design:paramtypes` on every decorated class hid inherited
constructor metadata. The shared fixture distinguishes absent, explicitly empty
and inherited constructors. The injection fixture also exercises a VexaScript
primary constructor. Separate checked and transpile-only runs guard against
accidentally depending on semantic analysis during emission.

Testing numeric enums exposed two independent bugs. An unsuffixed integer
constant could fail the `int` assignability test in a VexaScript file, even
though the analyzer had resolved its value. Both emitters also restarted
numbering at zero after a computed initializer. The existing `Flags.Next`
snapshot recorded this incorrect zero. Reading the preceding member at runtime
preserves the computed value without evaluating the initializer twice. Tests
exercise the same source in checked VexaScript and transpiled TypeScript.

The full TypeScript suite missed a self-hosting issue in the previous editor
change. The VexaScript checker retained optional property types after cache
writes. Returning the local values makes their types explicit. Run the checked
compiler bootstrap after edits to editor dependencies in the CLI graph too.

The incremental cache test originally toggled metadata on a class with no
declared constructor. It now uses an explicit empty constructor so the option
changes the emitted code and the test still detects a stale cache.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
