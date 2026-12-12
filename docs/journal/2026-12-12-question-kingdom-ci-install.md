# Concurrent dependency installation in the Question Kingdom tests

The compiler parity and self-hosting job passed for `8ab8182d`. The coverage job
failed when two sample tests tried to install the Question Kingdom dependencies
at the same time. One `pnpm add` installed the packages. The other returned
`ENOENT` while renaming a temporary file to `node_modules/.pnpm/lock.yaml`.

The successful local suite already had the sample dependencies installed, so
it never exercised concurrent installation. The workflow now installs the
sample's runtime dependencies from its frozen lockfile before the coverage job
runs the shared sample suites. The sample source and compiler checks stay the
same.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
