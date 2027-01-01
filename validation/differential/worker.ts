import { createInterface } from "node:readline";
import { inspect, execute } from "./compiler";
import type { Trial } from "./generator";

const lines = createInterface({ input: process.stdin });
lines.on("line", line => {
  const { source, expected, go }: Pick<Trial, "source" | "expected"> & { go: string[] } = JSON.parse(line);
  const ts = inspect(source);
  const failures: Record<string, string> = {};
  // Byte-identical outputs share one execution. Each distinct program gets a fresh context.
  const programs = new Map<string, string | undefined>();
  if (expected !== undefined) {
    for (const [i, code] of [ts.code, ts.unchecked, ...go].entries()) {
      if (!code) continue;
      if (!programs.has(code)) {
        try {
          const value = execute(code);
          programs.set(code, value === expected ? undefined : "returned " + String(value));
        } catch (error) {
          programs.set(code, String(error));
        }
      }
      const error = programs.get(code);
      if (error) failures[["ts.runtime", "ts.uncheckedRuntime", "go.runtime", "go.uncheckedRuntime"][i]!] = error;
    }
  }
  process.stdout.write(JSON.stringify({ ts, failures, executions: programs.size }) + "\n");
});
