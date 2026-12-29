import { ExprStatement, Identifier, Program } from "compiler/syntax/ast";
import { describe, expect, it } from "../test/expect";
import { cacheProgram } from "./programCache";
import { Vfs } from "compiler/vfs";

describe("runtime program cache", () => {
  it("stores and reloads programs by source path and hash in localStorage", async () => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const storageState = new Map<string, string>();
    const fakeStorage = {
      getItem(key: string): string | null {
        return storageState.get(key) ?? null;
      },
      setItem(key: string, value: string): void {
        storageState.set(key, value);
      },
    };

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: fakeStorage,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {},
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {},
    });

    try {
      const sourceFilePath = "/runtime/runtime.d.ts";
      const program = new Program([new ExprStatement(new Identifier("answer"))]);
      let generateCount = 0;

      const first = await cacheProgram(sourceFilePath, "hash-a", async () => {
        generateCount += 1;
        return program;
      });
      const second = await cacheProgram(sourceFilePath, "hash-a", async () => {
        generateCount += 1;
          return new Program([]);
      });
      const third = await cacheProgram(sourceFilePath, "hash-b", async () => {
        generateCount += 1;
          return new Program([]);
      });

      expect(storageState.has("vexa.runtime.program-cache.v4./runtime/runtime.d.ts")).toBe(true);
      expect(storageState.has("vexa.runtime.program-cache.v4./runtime/runtime.d.ts_hash")).toBe(true);
      expect(first).toEqual(program);
      expect(second).toEqual(program);
      expect(second).toBeInstanceOf(Program);
      expect(second.body[0]).toBeInstanceOf(ExprStatement);
      expect((second.body[0] as ExprStatement).expression).toBeInstanceOf(Identifier);
      expect(third.body).toEqual([]);
      expect(generateCount).toBe(2);
    } finally {
      if (previousDescriptor) {
        Object.defineProperty(globalThis, "localStorage", previousDescriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
      if (previousWindow) {
        Object.defineProperty(globalThis, "window", previousWindow);
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
      if (previousDocument) {
        Object.defineProperty(globalThis, "document", previousDocument);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    }
  });

  it("retains a Node declaration tree without serializing it and replaces it on a hash change", async () => {
    let serialized = 0;
    const source = "/runtime/identity.d.ts";
    const original = Object.assign(new Program([]), {
      toJSON() {
        serialized++;
        return {};
      }
    });
    const load = () => Promise.resolve(new Program([]));
    const first = await cacheProgram(source, "v1", async () => original);
    const same = await cacheProgram(source, "v1", load);
    const changed = await cacheProgram(source, "v2", load);
    expect(serialized).toBe(0);
    expect(same).toBe(first);
    expect(changed === first).toBe(false);
    expect(await cacheProgram(source, "v2", load)).toBe(changed);
  });

  it("keeps Node programs in memory without touching VFS or localStorage", async () => {
    const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const previousBuiltinModule = process.getBuiltinModule;
    const writes = new Map<string, string>();
    let localStorageReads = 0;
    let builtinModuleReads = 0;
    let vfsReads = 0;

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        localStorageReads += 1;
        throw new Error("localStorage should not be touched in Node");
      },
    });

    class FakeVfs extends Vfs {
      override async readFile(path: string): Promise<string> {
        vfsReads += 1;
        const value = writes.get(path);
        if (!value) {
          throw new Error(`missing ${path}`);
        }
        return value;
      }

      override async writeFile(path: string, data: string | ArrayBufferView): Promise<void> {
        writes.set(path, typeof data === "string" ? data : new TextDecoder().decode(data));
      }
    }

    const fakeVfs = new FakeVfs();
    process.getBuiltinModule = ((id: string) => {
      builtinModuleReads += 1;
      return previousBuiltinModule.call(process, id);
    }) as typeof process.getBuiltinModule;

    try {
      const sourceFilePath = "/runtime/node-vfs.d.ts";
      const program = new Program([]);
      let generateCount = 0;

      const first = await cacheProgram(sourceFilePath, "hash-a", async () => {
        generateCount += 1;
        return program;
      }, fakeVfs);
      const second = await cacheProgram(sourceFilePath, "hash-a", async () => {
        generateCount += 1;
          return new Program([new ExprStatement(new Identifier("later"))]);
      }, fakeVfs);

      expect(first).toEqual(program);
      expect(second).toEqual(program);
      expect(generateCount).toBe(1);
      expect(localStorageReads).toBe(0);
      expect(builtinModuleReads).toBe(0);
      expect(vfsReads).toBe(0);
      expect(writes.size).toBe(0);
    } finally {
      process.getBuiltinModule = previousBuiltinModule;
      if (previousDescriptor) {
        Object.defineProperty(globalThis, "localStorage", previousDescriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

});
