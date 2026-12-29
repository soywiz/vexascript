const { execFile } = require("node:child_process");
const { copyFile, cp, mkdir, mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { promisify } = require("node:util");
const { targets, nativeManifest, releaseManifest, bundle } = require("./buildGo.cjs");

const root = resolve(__dirname, "..");
const output = join(root, "packages");

async function pack(manifest, files) {
  const cwd = await mkdtemp(join(tmpdir(), "vexa-pack-"));
  try {
    await writeFile(join(cwd, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
    await copyFile(join(root, "LICENSE"), join(cwd, "LICENSE"));
    for (const [source, destination] of files) {
      await cp(source, join(cwd, destination), { recursive: true });
    }
    const { stdout } = await promisify(execFile)("npm", ["pack", "--ignore-scripts", "--silent"], {
      cwd, shell: process.platform === "win32"
    });
    const archive = stdout.trim();
    await copyFile(join(cwd, archive), join(output, archive));
    console.log(archive);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function main() {
  await mkdir(output, { recursive: true });
  for (const target of targets) {
    if (process.argv.includes("--host") && target.id !== process.platform + "-" + process.arch) continue;
    if (process.argv.includes("--vscode") && target.vscode) await bundle(target);
    await pack(nativeManifest(target), [[target.binary, "bin/" + target.executable]]);
  }
  await pack(releaseManifest(), ["README.md", "dist", "bin"].map((file) => [join(root, file), file]));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
