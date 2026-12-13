# Preserve declaration scope when checking array elements

The Go checker resolved a bracket array's element alias to text before comparison and then looked up the resulting class names in the caller's module. Arrays whose element types referenced private declarations lost class inheritance. Array callbacks also used the caller's scope when a field's array belonged to a different module.

Resolve the array element for comparison in its declaration scope, and use that scope for contextual array callback parameters. The shared fixtures pass an array with a union containing a module-private subtype to a readonly base-type array parameter. They also verify that `forEach` sees the declared string property of the array element.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
