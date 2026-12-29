import { describe, expect, it } from "../vexa-ts/compiler/test/expect";
import { renderSelfHostSummary } from "./selfHostCi";

describe("self-hosting CI summary", () => {
  it("compares four compilers side by side and verifies later generations separately", () => {
    const summary = renderSelfHostSummary([
      { name: "TypeScript bootstrap", status: "passed", detail: "Fixed point abc123." },
      { name: "Independent esbuild seed bootstrap", status: "passed", detail: "Fixed point abc123." },
    ], "Linux", [
      {
        workload: "VexaScript compiler (transpile only)",
        typescript: { milliseconds: 2300 }, go: { milliseconds: 1000 },
        typescript6: { milliseconds: 4100 }, typescript7: { milliseconds: 400 },
      },
      {
        workload: "VexaScript compiler (with type checks)",
        typescript: { milliseconds: 4800, diagnostics: 11 }, go: { milliseconds: 2400, diagnostics: 15 },
        typescript6: { milliseconds: 7000 }, typescript7: { milliseconds: 680 },
      },
      { workload: "Collections example (transpile only)", typescript: { milliseconds: 900 }, go: { milliseconds: 12 } },
      { workload: "Collections example (with VexaScript checks)", typescript: { milliseconds: 1000 }, go: { milliseconds: 18 } },
      { workload: "Hello World (transpile only)", typescript: { milliseconds: 800 }, go: { milliseconds: 5 } },
      { workload: "Hello World (with VexaScript checks)", typescript: { milliseconds: 820 }, go: { milliseconds: 7 } },
    ], ["TypeScript 6.0.3", "TypeScript 7.0.2"]);
    const [timings, verification] = summary.split("## Self-hosting verification");
    expect(timings).toContain("| Workload | VexaScript (TypeScript) | VexaScript (Go) | TypeScript 6 (TypeScript) | TypeScript 7 (Go) |");
    expect(timings).toContain("| VexaScript compiler (transpile only) | 2.300 s | 1.000 s | 4.100 s | 0.400 s |");
    expect(timings).toContain("its own checker for checked builds");
    expect(timings).toContain("use `--noCheck` for unchecked builds and emit JavaScript per file");
    expect(timings).toContain("Official versions measured: TypeScript 6.0.3, TypeScript 7.0.2.");
    expect(timings).toContain("| VexaScript compiler (with type checks) | 4.800 s (11 diagnostics) | 2.400 s (15 diagnostics) | 7.000 s | 0.680 s |");
    expect(timings).toContain("A diagnostic count means the checked compilation failed its CI requirement.");
    expect(timings).toContain("use the same entrypoint, including modules the normal entrypoint loads dynamically");
    expect(timings).toContain("| Collections example (transpile only) | 0.900 s | 0.012 s | — | — |");
    expect(timings).toContain("| Collections example (with VexaScript checks) | 1.000 s | 0.018 s | — | — |");
    expect(timings).toContain("| Hello World (transpile only) | 0.800 s | 0.005 s | — | — |");
    expect(timings).toContain("| Hello World (with VexaScript checks) | 0.820 s | 0.007 s | — | — |");
    expect(timings).not.toContain("esbuild");
    expect(verification).toContain("Generations 2 and 3 run the generated JavaScript compiler.");
    expect(verification).toContain("Independent esbuild seed bootstrap");
    expect(verification).not.toContain(" s |");
  });

  it("reports incomplete parity and shows unavailable timings", () => {
    const summary = renderSelfHostSummary([{
      name: "Native Go first generation compared with TypeScript",
      status: "pending",
      detail: "Compiler bundles differ",
    }], "Linux", [{ workload: "Hello World", typescript: { milliseconds: 800 } }]);
    expect(summary).toContain("| Hello World | 0.800 s | — | — | — |");
    expect(summary).toContain("pending. Compiler bundles differ");
    expect(summary).toContain("Status: **checks passed, output parity incomplete** on Linux.");
  });

  it("reports strict native bootstrap failures as failed", () => {
    const summary = renderSelfHostSummary([{
      name: "Native Go bootstrap",
      status: "failed",
      detail: "First generation exited with a diagnostic",
    }], "Linux", []);
    expect(summary).toContain("Status: **failed** on Linux.");
  });
});
