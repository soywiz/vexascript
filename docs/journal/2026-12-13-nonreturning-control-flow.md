# Non-returning control flow

Both checkers treated calls with return type never as normal continuation points in several statement contexts. The parser source uses this pattern to reject unexpected tokens before reading their fields. Its valid uses produced nullable-access and argument errors when the rejected branch was left reachable.

Both checkers now use the resolved type of a call when checking guard continuation, missing return paths and switch fallthrough. A switch also recognizes nested statements that exit on every path. Checks that need resolved expression types run after the case bodies and retain their original diagnostic order.

The shared fixtures compile and run guard examples with the same JavaScript output. A second case verifies that a nullable branch continues to produce an error when its call can return.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
