# CLI invocation parity

The invocation audit compared forty-seven commands across both implementations. It covered documented options, error status and text, direct execution, and output files. Build timing values were normalized during comparison.

The Go CLI now prints the expanded command listing for an unknown help topic and uses the same error for an omitted build or bundle entrypoint. A packed run command follows the existing TypeScript launcher behavior. Both language servers exit unsuccessfully when their input closes before the shutdown request.

The TypeScript launcher preserves transport arguments, but its Node server explicitly opens standard input and output. A socket test that waited for an incoming connection therefore timed out. The shared fixture sends the ordinary stdio handshake with a transport flag to test the public behavior.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
