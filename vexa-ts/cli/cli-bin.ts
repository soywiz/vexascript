import "./localVfs";
import { spawn } from "node:child_process";
import { COMPILER_VERSION } from "../compiler/compilerVersion";
import CLI_HELP_TEXT from "./help.txt?text";
import { fileExists } from "../compiler/utils/fs";
import { resolve } from "../compiler/utils/path";

function isVersionRequest(argv: string[]): boolean {
  return argv.includes("--version") || argv.includes("-V");
}

function isHelpRequest(argv: string[]): boolean {
  return argv.length <= 2
    || (argv.length === 3 && (argv[2] === "--help" || argv[2] === "-h" || argv[2] === "help"));
}

async function runSourceCliIfAvailable(argv: string[]): Promise<boolean> {
  const sourceCliPath = resolve(process.cwd(), "vexa-ts", "cli", "cli.ts");
  const tsxLoaderPath = resolve(process.cwd(), "node_modules", "tsx", "dist", "loader.mjs");
  const textModuleLoaderPath = resolve(process.cwd(), "scripts", "registerTextModuleLoader.cjs");
  if (
    !(await fileExists(sourceCliPath))
    || !(await fileExists(tsxLoaderPath))
    || !(await fileExists(textModuleLoaderPath))
  ) {
    return false;
  }

  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(process.execPath, [
      "--import",
      "tsx",
      "--import",
      textModuleLoaderPath,
      sourceCliPath,
      ...argv.slice(2)
    ], {
      stdio: "inherit",
      cwd: process.cwd(),
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      reject(new Error(`Source CLI exited with code ${code ?? 1}`));
    });
  });
  return true;
}

async function main(argv: string[] = process.argv): Promise<void> {
  if (isVersionRequest(argv)) {
    process.stdout.write(`${COMPILER_VERSION}\n`);
    return;
  }
  if (isHelpRequest(argv)) {
    process.stdout.write(CLI_HELP_TEXT);
    return;
  }

  if (await runSourceCliIfAvailable(argv)) {
    return;
  }

  (globalThis as { __vexaCliBootstrappedEntry?: boolean }).__vexaCliBootstrappedEntry = true;
  const { runCli, DiagnosticError } = await import("./cli.ts");
  try {
    await runCli(argv);
  } catch (error) {
    if (!(error instanceof DiagnosticError)) {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  }
}

// Keep the process alive while the dynamic CLI import resolves; otherwise the
// bundled entry can exit before the Promise-only bootstrap finishes.
const bootstrapKeepAlive = setTimeout(() => undefined, 1 << 30);

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    if ((process.exitCode ?? 0) !== 0) {
      const { exitAfterStdio } = await import("./io");
      await exitAfterStdio(Number(process.exitCode ?? 1));
    }
    clearTimeout(bootstrapKeepAlive);
  });
