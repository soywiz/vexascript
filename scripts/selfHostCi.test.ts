import { describe, expect, it } from "../compiler/test/expect";
import { renderSelfHostSummary } from "./selfHostCi";

describe("self-hosting CI summary", () => {
  it("compares the two implementations side by side and verifies later generations separately", () => {
    const summary = renderSelfHostSummary([
      { name: "TypeScript bootstrap", status: "passed", detail: "Fixed point abc123." },
      { name: "Independent esbuild seed bootstrap", status: "passed", detail: "Fixed point abc123." },
    ], "Linux", [
      { workload: "VexaScript compiler (transpile only)", typescript: { milliseconds: 2300 }, go: { milliseconds: 1000 } },
      { workload: "VexaScript compiler (with VexaScript checks)", typescript: { milliseconds: 4800, diagnostics: 11 }, go: { milliseconds: 2400, diagnostics: 15 } },
      { workload: "Collections example (transpile only)", typescript: { milliseconds: 900 }, go: { milliseconds: 12 } },
      { workload: "Collections example (with VexaScript checks)", typescript: { milliseconds: 1000 }, go: { milliseconds: 18 } },
      { workload: "Hello World (transpile only)", typescript: { milliseconds: 800 }, go: { milliseconds: 5 } },
      { workload: "Hello World (with VexaScript checks)", typescript: { milliseconds: 820 }, go: { milliseconds: 7 } },
    ]);
    const [timings, verification] = summary.split("## Self-hosting verification");
    expect(timings).toContain("| Workload | TypeScript time | Go time |");
    expect(timings).toContain("| VexaScript compiler (transpile only) | 2.300 s | 1.000 s |");
    expect(timings).toContain("Transpile-only rows use `--transpile-only`.");
    expect(timings).not.toContain("tsc");
    expect(timings).toContain("| VexaScript compiler (with VexaScript checks) | 4.800 s (11 diagnostics) | 2.400 s (15 diagnostics) |");
    expect(timings).toContain("A diagnostic count marks a timed rejection before emission.");
    expect(timings).toContain("including modules the normal entrypoint loads dynamically");
    expect(timings).toContain("| Collections example (transpile only) | 0.900 s | 0.012 s |");
    expect(timings).toContain("| Collections example (with VexaScript checks) | 1.000 s | 0.018 s |");
    expect(timings).toContain("| Hello World (transpile only) | 0.800 s | 0.005 s |");
    expect(timings).toContain("| Hello World (with VexaScript checks) | 0.820 s | 0.007 s |");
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
    expect(summary).toContain("| Hello World | 0.800 s | — |");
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
