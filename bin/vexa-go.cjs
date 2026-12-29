#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { join, dirname } = require("node:path");
const { version, optionalDependencies } = require("../package.json");

function main() {
  const name = "@soywiz/vexascript-" + process.platform + "-" + process.arch;
  let manifest;
  if (optionalDependencies?.[name] === version) {
    try {
      manifest = require.resolve(name + "/package.json");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  if (!manifest || require(manifest).version !== version || require(manifest).name !== name) {
    console.error("Missing " + name + "@" + version + ". Install with optional dependencies enabled or run vexa for TypeScript.");
    process.exitCode = 1;
    return;
  }
  const executable = join(dirname(manifest), "bin", process.platform === "win32" ? "vexa.exe" : "vexa");
  const child = spawn(executable, process.argv.slice(2), { stdio: "inherit" });
  child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code;
  });
}

main();
