const { execFile } = require("node:child_process");
const { chmod, copyFile, mkdir, mkdtemp, rename, rm } = require("node:fs/promises");
const { join, resolve } = require("node:path");
const { promisify } = require("node:util");
const root = resolve(__dirname, "..");
const manifest = require("../package.json");

const targets = [
  "darwin-arm64", "darwin-x64",
  "linux-arm", "linux-arm64", "linux-ia32", "linux-x64",
  "win32-arm64", "win32-ia32", "win32-x64",
  "freebsd-x64", "freebsd-arm64"
].map((id) => {
  const [platform, arch] = id.split("-");
  const executable = platform === "win32" ? "vexa.exe" : "vexa";
  return {
    id, platform, arch, executable,
    goos: platform === "win32" ? "windows" : platform,
    goarch: { x64: "amd64", ia32: "386" }[arch] || arch,
    vscode: platform !== "freebsd" && arch !== "ia32",
    binary: join(root, "vexa-go/dist", id, executable)
  };
});

function nativeManifest(target) {
  const { version, license, repository } = manifest;
  return {
    name: "@soywiz/vexascript-" + target.id, version, license, repository,
    description: "VexaScript native CLI for " + target.id,
    os: [target.platform], cpu: [target.arch],
    bin: { "vexa-go": "bin/" + target.executable },
    files: ["bin"], preferUnplugged: true
  };
}

function releaseManifest() {
  const optionalDependencies = Object.fromEntries(targets.map((target) => {
    const { name, version } = nativeManifest(target);
    return [name, version];
  }));
  return {
    ...manifest,
    bin: { ...manifest.bin, "vexa-go": "bin/vexa-go.cjs" },
    files: [...manifest.files, "bin"],
    optionalDependencies
  };
}

async function build(target) {
  console.log("Building " + target.id);
  await promisify(execFile)("go", [
    "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", target.binary, "./vexa-go/cli"
  ], {
    cwd: root,
    env: { ...process.env, GOOS: target.goos, GOARCH: target.goarch, GOARM: "7", CGO_ENABLED: "0" }
  });
  await chmod(target.binary, 0o755);
}

async function bundle(target, output = join(root, "plugins/vscode/dist/native")) {
  const dir = join(output, target.id);
  await mkdir(dir, { recursive: true });
  // macOS can retain the previous code signature when an executable is
  // overwritten in place. Publish a complete new file on the same volume.
  const stage = await mkdtemp(join(dir, ".bundle-"));
  try {
    const binary = join(stage, target.executable);
    await copyFile(target.binary, binary);
    await rename(binary, join(dir, target.executable));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function main(args) {
  const host = process.platform + "-" + process.arch;
  const vscode = args.includes("--vscode");
  const selected = args.includes("--all")
    ? targets.filter((target) => !vscode || target.vscode)
    : targets.filter((target) => target.id === host);
  if (!selected.length && !vscode) throw new Error("Unsupported platform " + host);
  for (const target of selected) {
    await build(target);
    if (vscode) await bundle(target);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => { console.error(error); process.exitCode = 1; });
}

module.exports = { targets, nativeManifest, releaseManifest, bundle };
