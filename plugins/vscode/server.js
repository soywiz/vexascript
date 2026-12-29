const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");

async function launchProcess(command, args, env = process.env) {
  const child = spawn(command, args, { env, windowsHide: true });
  await once(child, "spawn");
  return child;
}

async function startServer({ extensionPath, backend, log, launch = launchProcess }) {
  const dist = path.join(extensionPath, "dist");
  if (backend === "go") {
    const executable = path.join(dist, "native", process.platform + "-" + process.arch,
      process.platform === "win32" ? "vexa.exe" : "vexa");
    try {
      const child = await launch(executable, ["lsp", "--stdio"]);
      log("Starting the Go language server at " + executable);
      return { child, backend: "go" };
    } catch (error) {
      log("Cannot launch the bundled Go server. " + error.message);
    }
  }

  const server = path.join(dist, "vexa.mjs");
  log("Starting the TypeScript language server at " + server);
  const child = await launch(process.execPath, [server, "--lsp", "--stdio"],
    { ...process.env, ELECTRON_RUN_AS_NODE: "1" });
  return { child, backend: "typescript" };
}

module.exports = { startServer };
