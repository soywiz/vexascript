# Checked compiler type text and loop exits

The checked compiler build exposed a string literal type ending in a backslash. The type text scanners treated every quote after a backslash as escaped, even after an even sequence. Detecting the full escape sequence keeps following union alternatives separate. Literal annotation resolution now uses the lexer for escaped values so annotations, expressions, and ambient declarations share the same decoding.

Functions ending in an unconditional loop were also reported as missing a return path. Both checkers now account for loops with a literal `true` condition or an omitted `for` condition. The shared regression includes a break consumed by a nested switch, a local labeled break, and branches that can leave the loop through an enclosing statement.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
