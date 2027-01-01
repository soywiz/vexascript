import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "./compiler";
import type { Trial } from "./generator";

// One request per process at a time. Never reuse a process after a missing reply.
export function probe<T>(command: string, args: string[], timeout = 10000) {
  function start() {
    const child = spawn(command, args, { env: { ...process.env, GOMEMLIMIT: "512MiB" } });
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let failure = "";
    child.stderr.setEncoding("utf8").on("data", data => { failure = (failure + data).slice(-4096); });
    child.on("error", err => { failure = err.message; });
    child.stdin.on("error", err => { failure ||= err.message; });
    return {
      async query(input: unknown): Promise<T> {
        const timer = setTimeout(() => {
          failure = "timeout";
          child.kill("SIGKILL");
        }, timeout);
        try {
          child.stdin.write(JSON.stringify(input) + "\n");
          const reply = await output.next();
          if (reply.done) throw Error(failure || "Unexpected exit");
          return JSON.parse(reply.value);
        } finally {
          clearTimeout(timer);
        }
      },
      close: () => child.kill("SIGKILL")
    };
  }
  let live: ReturnType<typeof start> | undefined;
  function close() {
    live?.close();
    live = undefined;
  }
  return {
    close,
    async query(input: unknown) {
      live ??= start();
      try {
        return await live.query(input);
      } catch (err) {
        close();
        throw err;
      }
    }
  };
}

export function probes(native: string) {
  const go = probe<Snapshot>(native, []);
  const ts = probe<{ ts: Snapshot; failures: Record<string, string>; executions: number }>(process.execPath, [
    "--max-old-space-size=768", "--import", "tsx", "--import", "./scripts/registerTextModuleLoader.cjs",
    fileURLToPath(new URL("./worker.ts", import.meta.url))
  ]);
  return {
    close() { go.close(); ts.close(); },
    async run({ source, expected }: Pick<Trial, "source" | "expected">) {
      const result = await go.query(source).catch(error => { throw Error("go.crash " + String(error)); });
      const reply = await ts.query({ source, expected, go: [result.code, result.unchecked] })
        .catch(error => { throw Error("ts.crash " + String(error)); });
      return { ...reply, go: result };
    }
  };
}
