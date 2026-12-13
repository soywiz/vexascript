# Predicate overloads and standalone emission parity

The array declarations already distinguish callbacks returning a type predicate from callbacks returning ordinary values. The TypeScript analyser reduced the predicate to a Boolean before overload inference. The native analyser bypassed predicate overloads. Both now retain the asserted type in the callback signature, infer the overload's generic result, and treat an actual predicate call as a Boolean expression. Early overload scoring defers an unresolved predicate constraint until the final instantiated signature can be checked.

The remaining standalone emission cases identified missing type and runtime behaviour in Go. The shared cases now cover overloaded compound assignment, extension calls inside other extensions, the public names of renamed functions, reads of delegated shorthand properties, increment on a class instance, and host detection. Integer literal division warnings are collected separately from semantic diagnostics. This keeps them in generated-code workflows and preserves the editor's diagnostic contract.

A prototype loaded the shared environment expressions as JSON text. The source loader returned text, while the self-hosted bundle treated it as a JSON object. Loading the declaration as an ordinary JSON asset now follows the same path as the existing operator names.

Two imports were valid single-file transpiler inputs with no bundled dependency present. The shared checked bundle cases use one small local declaration so both graph builders can resolve the extension before emitting JavaScript. All 58 audited source examples now have shared inputs and an explicit CLI contract.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
