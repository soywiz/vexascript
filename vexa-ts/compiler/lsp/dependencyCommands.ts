import type { ExecuteCommandParams } from "vscode-languageserver/node.js";
import { relative, resolve as resolvePath } from "compiler/utils/path";
import { vfs } from "compiler/vfs";
import { declaresDependency } from "../project/dependencies";
import type { DependencyInstallTarget } from "../editor/installDependencyFixes";

export interface DependencyCommands {
  /** Command id advertised via executeCommandProvider that re-publishes diagnostics. */
  refreshDiagnosticsCommand: string;
  /** Command id and Node-only callback used by missing dependency quick fixes. */
  installDependenciesCommand?: string;
  installDependencies?: (target: DependencyInstallTarget) => Promise<void>;
}

export async function executeCommand(
  workspace: DependencyCommands, params: ExecuteCommandParams, refreshDocuments: () => void
): Promise<void> {
  if (params.command === workspace.installDependenciesCommand && workspace.installDependencies) {
    const target = params.arguments?.[0] as Partial<DependencyInstallTarget> | undefined;
    if (typeof target?.packageRoot !== "string" || !target.packageRoot ||
        typeof target.packageName !== "string" || !target.packageName) {
      throw new Error("Invalid dependency installation target");
    }
    await workspace.installDependencies({ packageRoot: target.packageRoot, packageName: target.packageName });
  } else if (params.command !== workspace.refreshDiagnosticsCommand) {
    return;
  }
  refreshDocuments();
}

function withinWorkspace(root: string, packageRoot: string): boolean {
  const path = relative(root, packageRoot);
  return path !== ".." && !path.startsWith("../");
}

export async function installDependencies(
  target: DependencyInstallTarget,
  sourceRoots: string[],
  runNpmInstall: (root: string) => Promise<{ code: number | null; stdout: string; stderr: string }>,
  log: (message: string) => void
): Promise<void> {
  const packageRoot = resolvePath(target.packageRoot);
  if (!sourceRoots.some(root => withinWorkspace(root, packageRoot))) {
    throw new Error(`Refusing to install dependencies outside the workspace: ${packageRoot}`);
  }

  let packageJson: unknown;
  try {
    packageJson = JSON.parse(await vfs().readFile(resolvePath(packageRoot, "package.json"))) as unknown;
  } catch {
    throw new Error(`Cannot read package.json in '${packageRoot}'`);
  }
  if (!declaresDependency(packageJson, target.packageName)) {
    throw new Error(`Dependency '${target.packageName}' is not declared in '${packageRoot}/package.json'`);
  }

  log(`Running npm install in ${packageRoot}`);
  const result = await runNpmInstall(packageRoot);
  if (result.stdout.trim().length > 0) {
    log(result.stdout.trim());
  }
  if (result.stderr.trim().length > 0) {
    log(result.stderr.trim());
  }
  if (result.code !== 0) {
    throw new Error(`npm install failed with exit code ${result.code ?? "unknown"}`);
  }
}
