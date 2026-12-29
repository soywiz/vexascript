import { describe, expect, it, join, readFile } from "./test/expect";
import { createUnconfiguredVfs, fileWriteData } from "./vfs";

describe("vfs layering", () => {
  it("keeps vexa-ts/compiler/vfs.ts free of Node-specific imports", async () => {
    const source = await readFile(join(process.cwd(), "vexa-ts", "compiler", "vfs.ts"), "utf8");

    expect(source.includes("node:")).toBe(false);
    expect(source.includes("LocalVfs")).toBe(false);
  });

  it("keeps the Node-backed VFS implementation in vexa-ts/cli/localVfs.ts", async () => {
    const source = await readFile(join(process.cwd(), "vexa-ts", "cli", "localVfs.ts"), "utf8");

    expect(source.includes('from "node:fs/promises"')).toBe(true);
    expect(source.includes("export class LocalVfs")).toBe(true);
    expect(source.includes("export const localVfs")).toBe(true);
  });

  it("passes through text and keeps only the bytes in an array buffer view", () => {
    const bytes = new Uint8Array([0, 7, 8, 0]);
    const view = new DataView(bytes.buffer, 1, 2);
    expect(fileWriteData("text")).toBe("text");
    expect(fileWriteData(view)).toEqual(new Uint8Array([7, 8]));
  });

  it("returns a placeholder VFS object when no global VFS has been configured", async () => {
    const unconfiguredVfs = createUnconfiguredVfs();

    expect(typeof unconfiguredVfs).toBe("object");
    await expect(unconfiguredVfs.readFile("/missing")).rejects.toThrow(
      "VFS has not been initialized. Call setVfs(...) before using compiler filesystem APIs."
    );
  });
});
