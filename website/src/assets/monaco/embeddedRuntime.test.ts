import { describe, expect, it } from "compiler/test/expect";
import { createEmbeddedRuntime } from "./embeddedRuntime";

describe("embedded editor runtime", () => {
  it("shares pending loads, retries after an outage and replaces placeholders together", async () => {
    const urls = { bundledRuntimeUrl: "ecma", bundledVexaRuntimeUrl: "vexa", bundledDomRuntimeUrl: "dom" };
    let attempts = 0;
    const runtime = createEmbeddedRuntime(urls, async url => {
      if (url !== "dom") return "// " + url;
      if (++attempts === 1) throw new Error("offline");
      return "interface Canvas {}";
    });
    const first = runtime.ready();
    expect(runtime.ready() === first).toBe(true);
    await expect(first).rejects.toThrow("offline");
    const contents = () => runtime.entries().flatMap(entry => entry.kind === "file" ? [entry.content] : []);
    expect(contents().every(text => text.includes("Loading"))).toBe(true);

    const loaded = await runtime.ready();
    expect(loaded.ambientDeclarations.length).toBe(1);
    expect(contents()).toEqual(["// ecma", "// vexa", "interface Canvas {}"]);
    expect((await runtime.ready()) === loaded).toBe(true);
    expect(attempts).toBe(2);
  });
});
