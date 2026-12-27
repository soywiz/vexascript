# Cold member completion in large workspaces

Opening `samples/zod/main.vx` from the repository root caused the server to build
a complete export list before the user requested a workspace search. A member
lookup also visited unrelated declarations, even when a local import already
identified an interface. A class or enum with the same name elsewhere could hide
its members.

The project index now shares disk reads, filters potential receivers using the
source, and builds syntax and declaration indexes on demand. A receiver-specific
lookup must leave the full export cache empty. An integration test counts four
syntax builds in a ten-file workspace and verifies that a later full lookup
finds the remaining exports without rereading those files. Shared package
preparation now uses the imports already discovered by the editor.

Deferring the full index alone helped the first completion but increased median
post-edit latency from 106 to 203 ms in an early experiment. A trace of the
Zod edit sequence counted about 298,000 disk-session lookups, including cache
hits. Inlay hints were searching for declarations even for calls with no
visible positional arguments. Reusing the checked member signature and skipping
irrelevant calls cut this to about 10,600 lookups. Trusting a single overload
unconditionally changed parameter labels on calls such as `Array.from`. Keep
the fallback for ambiguous signatures and exercise built-in labels through the
shared protocol fixture.

Four isolated VS Code 1.151.1 profiles per revision, alternating order, gave
these medians in milliseconds against `bb43352b`. These numbers include editor
scheduling and are descriptive only.

| Zod operation | Before | After |
| --- | ---: | ---: |
| First completion | 1834 | 1234.5 |
| Repeated completion | 5 | 5.25 |
| While typing | 31.5 | 20 |
| After edit | 98.5 | 100.5 |
| Local diagnostic | 282 | 267.5 |
| Typo diagnostic | 288.5 | 294.5 |

A separate stdio run returned the same 62 suggestions. File status calls
fell from 3,008 to 1,490. Both runs still read 1,049 files, so disk access
on large or remote workspaces remains worth measuring.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
