import { describe, expect, it } from "../compiler/test/expect";
import { renderSelfHostSummary } from "./selfHostCi";

describe("self-hosting CI summary", () => {
  it("reports the JavaScript fixed-point stage", () => {
    const summary = renderSelfHostSummary([
      {
        name: "VexaScript JavaScript",
        elapsedMilliseconds: 2300,
        status: "passed",
        detail: "two generations are byte-identical (abc123)",
      },
    ], "Linux");

    expect(summary).toContain("## VexaScript JavaScript self-hosting");
    expect(summary).toContain("| VexaScript JavaScript | 2.300 s | passed | two generations are byte-identical (abc123) |");
    expect(summary).toContain("Status: **passed** on Linux.");
  });

  it("reports the esbuild seed separately from the native Go compiler", () => {
    const summary = renderSelfHostSummary([{
      name: "esbuild (Go API) generation 1",
      elapsedMilliseconds: 100,
      status: "passed",
      detail: "",
    }, {
      name: "VexaScript (native Go implementation) bootstrap",
      elapsedMilliseconds: 50,
      status: "pending",
      detail: "Unsupported syntax 'import'",
    }], "Linux");

    expect(summary).toContain("| esbuild (Go API) generation 1 | 0.100 s | passed |");
    expect(summary).toContain("| VexaScript (native Go implementation) bootstrap | 0.050 s | pending | Unsupported syntax 'import' |");
    expect(summary).toContain("Status: **checks passed, bootstrap incomplete** on Linux.");
  });

  it("reports strict native bootstrap failures as failed", () => {
    const summary = renderSelfHostSummary([{
      name: "VexaScript (native Go implementation) bootstrap",
      elapsedMilliseconds: 50,
      status: "failed",
      detail: "First generation exited with a diagnostic",
    }], "Linux");

    expect(summary).toContain("Status: **failed** on Linux.");
  });
});
