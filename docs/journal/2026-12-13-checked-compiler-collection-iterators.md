# Collection iterators in checked compilation

Several compiler modules build arrays from `Map.keys()` and `Map.values()`. The declaration return types are `MapIterator<K>` and `MapIterator<V>`. Both checkers now keep the element type of those iterators when a spread builds an array. The TypeScript checker also uses the element of a spread argument when it infers a type for an empty array that receives a `push`.

A map constructed with explicit type arguments and zero runtime arguments could previously select the non-generic constructor. Constructor selection now retains the type arguments for calls with and without `new`, and reports the maximum supported count when too many are supplied. Go also uses the standard collection member declarations and keeps the resolved element declaration through indexing and methods that return `this`. The shared cases check the output of a sorted map iterator and the error when a string property is assigned to a number.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
