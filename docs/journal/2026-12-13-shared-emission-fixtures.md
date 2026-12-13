# Shared standalone emission inputs

An inventory of the emitter tests found 58 standalone sources with static inputs. Both CLIs produced the same checked bundle or diagnostics for 49 of them. Those sources and outputs now live in the shared fixtures, and the original TypeScript tests continue to assert properties of the transpiler's output using the same sources.

The initial inventory looked only at string literals passed directly to the transpiler and missed most sources. The corpus also builds inputs from local constants and arrays of source lines. Resolving those static expressions made the comparison possible without running test-specific setup.

The comparison exposed several divergent compiler behaviors and two tests that reference a dependency unavailable in the standalone bundle. The latter exercise single-file emission, which keeps imports for later resolution. A bundle must resolve those imports before emission.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
