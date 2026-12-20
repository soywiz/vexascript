# Staging release archives from a tag

The 0.14.0 release used an annotated tag at `ee960ea5`. The GitHub API
accepted a draft, but the development network denied access to
`uploads.github.com`. Retrying the upload left the draft empty. Check
the draft before retrying an interrupted release creation. The tag and
draft can both exist after a failed upload.

## Building the archives

An initial clean build ran the VS Code package's `install` lifecycle
script during dependency installation. That script tries to package and
install the extension into a local editor. It stopped before installation
because the nested package could not find esbuild. Install the extension
dependencies with `--ignore-scripts` and add the root package's
`node_modules/.bin` to PATH for the explicit bundle step.

A clean build from the tag in a second directory produced different
archives. Comparing decompressed entries showed differences in four
npm files and two VSIX files. The text loader embeds absolute paths in
esbuild module identifiers and source maps. After normalizing only the
checkout prefix in `vexa-text-module:` names, the bytes and executable
bits matched in all 11 npm files and 214 VSIX files. Archive checksums
identify a particular build. Keep the checksums with the files they
describe, and smoke-test the actual staged files.

## Publication boundary

The staging workflow builds with read permissions. A separate runner
attaches the two archives and `publish.sha256` to a matching draft
without running project scripts or overwriting existing assets.
Publishing the draft starts the registry jobs. The npm package and
Marketplace extension have independent authentication and failure modes.
Verify the published versions separately.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
