# Reuse the TypeScript distribution across CLI fixtures

Each shared fixture started a new TypeScript source loader. With several
hundred cases, the repeated loader work dominated the duration of a parity run.
The suite now builds the distribution once in its own temporary directory and
runs the same bundled CLI for each TypeScript case. The directory is isolated
from the distribution used by the packaging tests and removed after the suite.

Protocol expectations resolve the runtime declaration files relative to the
executable being tested. The distribution includes the same declaration assets
as the source CLI. AST fixtures compare the decoded JSON so JavaScript class field initialization order cannot affect the result.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
