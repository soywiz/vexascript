# MCP edits after external file changes

## Reproduction

Run a single MCP server against a temporary copy of `testFixtures/parity/mcp-project/rename.vx`. Request document symbols, change both instances of `greet` on disk to `salutation`, then request symbols and rename the call to `welcome` with apply enabled. The native CLI saw the new symbol. The TypeScript CLI continued to report `greet` and wrote `welcomeation` at both locations. A rejected file read also remained cached after the file was created.

The extension's bundled JavaScript entry point starts an LSP server even when given MCP arguments. The reproducer must use the CLI's `mcp` command with newline-delimited JSON-RPC. Restarting it between calls hid the problem. The original rename fixture also passed because a successful apply cleared the server-wide cache and the input stayed unchanged across requests.

## Resolution

Keep the TypeScript session map inside each tool request. Recursive imports still reuse sessions. This matches the native server's lifetime without introducing file watchers or timestamps.

Move the TypeScript writer to `cli/mcp/workspaceEdit.ts` alongside the Go equivalent. The TypeScript implementation uses the LSP text document helper for UTF-16 edits. The native writer previously iterated in reverse array order, which worked when references were already in ascending order. A reversed pair on different lines still passed because a change in line length leaves other line numbers intact. Putting both references after an emoji on the same line exposed the wrong second replacement. Go now sorts a copy of the changes before applying them in reverse.

Both writers prepare the files, preserve permission bits and check the content before replacing each physical file. A deterministic test uses two URIs for the same file to trigger a conflict after one write. Each writer detects it and restores the original content. This remains best-effort rollback. There is no filesystem-wide transaction or lock against other writers.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
