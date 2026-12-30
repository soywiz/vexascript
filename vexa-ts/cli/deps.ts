import type { VexaProject } from "../compiler/project/project";
import { fileExists } from "../compiler/utils/fs";
import { resolve } from "../compiler/utils/path";
import { vfs } from "../compiler/vfs";
import { runCommand } from "./io";

export function packageManagerCommand(platform: NodeJS.Platform = process.platform): "pnpm" | "pnpm.cmd" {
  return platform === "win32" ? "pnpm.cmd" : "pnpm";
}

async function isPackageInstalled(projectDir: string, pkg: string): Promise<boolean> {
  return fileExists(resolve(projectDir, "node_modules", pkg));
}

async function ensurePackageJson(projectDir: string): Promise<void> {
  const pkgPath = resolve(projectDir, "package.json");
  if (!(await fileExists(pkgPath))) {
    await vfs().writeFile(pkgPath, JSON.stringify({ type: "module" }, null, 2) + "\n");
  }
}

async function detectPackageManager(projectDir: string): Promise<"pnpm" | "npm"> {
  return (await fileExists(resolve(projectDir, "pnpm-lock.yaml"))) ? "pnpm" : "npm";
}

export async function ensureRuntimeDependencies(project: VexaProject | null): Promise<void> {
  if (!project) return;
  const { projectDir, dependencies } = project;
  const pkgs = Object.entries(dependencies);
  if (pkgs.length === 0) return;

  const missing = await Promise.all(
    pkgs.map(async ([pkg]) => ({ pkg, missing: !(await isPackageInstalled(projectDir, pkg)) }))
  );
  const toInstall = missing.filter((x) => x.missing).map((x) => x.pkg);
  if (toInstall.length === 0) return;

  await ensurePackageJson(projectDir);
  const pm = await detectPackageManager(projectDir);

  const specs = toInstall.map((pkg) => {
    const version = dependencies[pkg];
    return version && version !== "*" ? `${pkg}@${version}` : pkg;
  });

  console.error(`Installing dependencies: ${specs.join(", ")}`);
  const args = pm === "pnpm" ? ["add", ...specs] : ["install", ...specs];
  await runCommand(pm === "pnpm" ? packageManagerCommand() : pm, args, { cwd: projectDir });
}
