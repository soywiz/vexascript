// The compiler and stdio server share one bundle. Only initialize the CLI
// in the short-lived process spawned by the test controller.
async function start(): Promise<void> {
  if (process.argv[2] !== "test") {
    await import("../../../vexa-ts/compiler/lsp/server");
    return;
  }
  const { runCli, DiagnosticError } = await import("../../../vexa-ts/cli/cli");
  try {
    await runCli();
  } catch (error) {
    if (!(error instanceof DiagnosticError)) throw error;
    process.exitCode = 1;
  }
}

void start().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
