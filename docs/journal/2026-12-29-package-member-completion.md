# Member completion on local values and package classes

## The cold request

A first completion at `context.req.param` in the Hono sample read over a
thousand files when the repository was the workspace. The same request
with only the sample directory open hid most of the cost. Trace directory
reads and session requests separately. The server must still discover
extension methods in other VexaScript files, including unsaved providers.

A first attempt that only batched directory traversal and skipped redundant
file checks left the Hono path probing every file. An earlier search asked
whether the name of the callback parameter denoted an enum. Removing that
search alone exposed the same pattern for `Context` and `HonoRequest`.
Both classes were already available in the imported declarations, including
their original source locations.

## Correctness and work bounds

- Use the bound local variable or parameter ahead of a same-named enum or
  namespace. An imported enum can bind as a variable. Compare the declaration
  with the import node before deciding that a variable is local.
- Resolve package classes through the session before falling back to workspace
  names. A class and an interface in an unrelated file used to replace the
  actual property with two incorrect suggestions. The shared CLI transcripts
  cover this case and three variants of shadowing on both servers.
- Keep the extension search. Read up to 16 directories at once while retaining
  depth-first order. A directory entry already states whether it is a file.
  Explicit path lookups keep the file check. Repeat searches filter cached
  negatives before requesting indexes and honor changed and open files.
  The concurrent two-file test reads both files once, performs zero file
  checks and parses only the matching file.
- Pass the external declarations and locations to cross-file diagnostics too.
  Without these inputs the first diagnostic after a faster completion became
  slower. A re-exported generic constructor reproduced two unrelated session
  probes. With the session metadata it makes zero. A directly exported class
  missed this regression because its symbol already resolved as a class.
- Keep the Node declaration tree in memory without a JSON round trip.
  The DOM program already stays alive for the process. Reuse its identity
  for the same path and hash and replace it on a hash change. Browser storage
  and explicit persistent storage still serialize programs.

## Measurements

Compare `12742ac1` with this change using the packaged TypeScript server
over stdio. Open the repository root with file watching enabled. Alternate
five fresh process pairs per sample. Request completion before the member
name, then diagnostics, five repeats and edits to prefixes of length one
through three. Check the returned item lists for the full name and each
prefix and compare the diagnostics. All compared responses matched.

Medians in milliseconds on the Linux Cloud machine. The repeated and edited
columns use the median within each process first. Absolute times varied with
machine load. Keep the automated checks on work and results.

| Sample | Version | First | Diagnostic | Repeated | Edited |
| --- | --- | ---: | ---: | ---: | ---: |
| Hono | Before | 7255.07 | 72.21 | 3.29 | 7.61 |
| Hono | After | 4211.12 | 27.09 | 2.93 | 11.40 |
| Zod | Before | 4693.37 | 1973.34 | 6.57 | 20.04 |
| Zod | After | 3651.18 | 1748.14 | 7.18 | 11.26 |

The first Hono completion improved in all five pairs. The first Zod
completion improved in three pairs. Repeated Zod and edited Hono medians
increased in this run. The server still reads candidate sources on first
use and the first Zod diagnostic remains expensive.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
