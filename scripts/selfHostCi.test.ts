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
    }], "Linux");

    expect(summary).toContain("| esbuild (Go API) generation 1 | 0.100 s | passed |");
    expect(summary).toContain("Native Go bootstrap of the TypeScript compiler sources: pending.");
  });
});
