# Keep the fulfillment type of each Promise.all position

The Go checker now expands each position of a tuple passed to `Promise.all` through the same collection analysis as `Promise.allSettled`. The shared cases check heterogeneous resolutions and report a type mismatch on a member of the resulting tuple.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
