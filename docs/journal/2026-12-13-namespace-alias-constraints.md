# Namespace type alias constraints

Checking an application of `Model.Value<Model.Entry>` incorrectly reported `Entry` as unknown, although the alias and its constraint were declared together in `Model`. The qualified name was resolved through the namespace, but validation could subsequently revisit that constraint from the consumer scope.

Using the namespace scope only in the qualified name resolver left the error in place. The diagnostic stack showed a second path through named type argument validation. The binder now records each type alias's declaration scope and the shared constraint check uses it. Go resolves namespace aliases from the same lexical location.

The shared CLI fixture checks the constrained alias, the inherited generic class field type and the standard library's ambient `Intl` namespace. It compares the emitted JavaScript and runs the bundle. Its invalid companion checks that an unexported namespace member and a missing export produce identical errors.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
