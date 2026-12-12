import { describe, expect, it } from "../compiler/test/expect";
import { renderSelfHostSummary } from "./selfHostCi";

describe("self-hosting CI summary", () => {
  it("compares the two implementations side by side and verifies later generations separately", () => {
    const summary = renderSelfHostSummary([
      { name: "TypeScript bootstrap", status: "passed", detail: "Fixed point abc123." },
      { name: "Independent esbuild seed bootstrap", status: "passed", detail: "Fixed point abc123." },
    ], "Linux", [
      { workload: "VexaScript compiler (transpile only)", typescript: 2300, go: 1000 },
      { workload: "VexaScript compiler (with type checks)", typescript: 5100, go: 4200 },
      { workload: "Collections example", typescript: 900, go: 12 },
      { workload: "Hello World", typescript: 800, go: 5 },
    ]);
    const [timings, verification] = summary.split("## Self-hosting verification");
    expect(timings).toContain("| Workload | TypeScript time | Go time |");
    expect(timings).toContain("| VexaScript compiler (transpile only) | 2.300 s | 1.000 s |");
    expect(timings).toContain("| VexaScript compiler (with type checks) | 5.100 s | 4.200 s |");
    expect(timings).toContain("| Collections example | 0.900 s | 0.012 s |");
    expect(timings).toContain("| Hello World | 0.800 s | 0.005 s |");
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
    }], "Linux", [{ workload: "Hello World", typescript: 800 }]);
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
