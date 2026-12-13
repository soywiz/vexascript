# JSX component arguments

Go now checks JSX attributes against the component's props parameter, including annotations on destructured bindings. It reports incompatible, missing, unknown and repeated attributes. The shared diagnostic fixture comes from the TypeScript analyzer's existing JSX tests.

A second fixture showed that TypeScript required callers to pass a destructured prop with a default value. Both implementations now treat the prop as optional and agree on the generated bundle and the default value used at runtime.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
