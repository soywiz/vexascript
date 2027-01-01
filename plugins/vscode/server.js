const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");

async function launchProcess(command, args, env = process.env) {
  const child = spawn(command, args, { env, windowsHide: true });
  await once(child, "spawn");
  return child;
}

function compilerCommand(extensionPath, backend) {
  const dist = path.join(extensionPath, "dist");
  if (backend === "go") {
    const command = path.join(dist, "native", process.platform + "-" + process.arch,
      process.platform === "win32" ? "vexa.exe" : "vexa");
    return { command, args: [] };
  }
  return { command: process.execPath, args: [path.join(dist, "vexa.mjs")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } };
}

async function startServer({ extensionPath, backend, log, launch = launchProcess }) {
  if (backend === "go") {
    const { command } = compilerCommand(extensionPath, backend);
    try {
      const child = await launch(command, ["lsp", "--stdio"]);
      log("Starting the Go language server at " + command);
      return { child, backend: "go" };
    } catch (error) {
      log("Cannot launch the bundled Go server. " + error.message);
    }
  }

  const { command, args, env } = compilerCommand(extensionPath, "typescript");
  log("Starting the TypeScript language server at " + args[0]);
  const child = await launch(command, [...args, "--lsp", "--stdio"], env);
  return { child, backend: "typescript" };
}

module.exports = { compilerCommand, startServer };
