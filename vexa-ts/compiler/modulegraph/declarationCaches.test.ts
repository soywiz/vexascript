import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Vfs, VfsStat } from "../vfs";
import { clearAmbientTypesCache, loadAmbientTypesForProject } from "./ambientTypes";
import { clearNodeModuleTypingsCache, getNodeModulePublicExports, getNodeModuleTypings, getNodeModuleTypingsForImportNames } from "./packageTypes";
import { resolveNodeModulesTypingsPath } from "./nodeTypes";

class Declarations extends Vfs {
  revision = 1;

  constructor(public symbol: string, readonly entry = "index.d.ts") {
    super();
  }

  override async stat(path: string) {
    if (path === "/node_modules/pkg/package.json" || path === "/node_modules/pkg/" + this.entry) {
      return new VfsStat(this.revision, true);
    }
    throw new Error("Missing file " + path);
  }

  override async readFile(path: string) {
    await this.stat(path);
    if (path.endsWith("package.json")) return JSON.stringify({ types: this.entry });
    return `export interface ${this.symbol} {}\ndeclare module "${this.symbol}" { export const value: number; }`;
  }
}

describe("declaration caches", () => {
  beforeEach(() => {
    clearNodeModuleTypingsCache();
    clearAmbientTypesCache();
  });

  it("resolves identical specifiers independently in different virtual filesystems", async () => {
    for (const entry of ["first.d.ts", "second.d.ts"]) {
      const vfs = new Declarations("Item", entry);
      assert.equal(await resolveNodeModulesTypingsPath("/main.vx", "pkg", { vfs }), "/node_modules/pkg/" + entry);
    }
  });

  it("isolates complete, public and selective declarations with identical paths and mtimes", async () => {
    const load = async (vfs: Vfs) => {
      const full = await getNodeModuleTypings("/main.vx", "pkg", { vfs });
      const names = await getNodeModulePublicExports("/main.vx", "pkg", { vfs });
      const some = await getNodeModuleTypingsForImportNames("/main.vx", "pkg", new Set(["First", "Second"]), { vfs });
      return { names: names.map(item => item.name), full: full?.declarations[0], some: some?.declarations[0] };
    };
    const first = await load(new Declarations("First"));
    const second = await load(new Declarations("Second"));
    assert.deepEqual(first.names, ["First"]);
    assert.deepEqual(second.names, ["Second"]);
    assert.ok(second.full && second.some);
    assert.notEqual(first.full, second.full);
    assert.notEqual(first.some, second.some);
  });

  it("shares an in-flight package traversal and retries after a failed dependency read", async () => {
    class Retrying extends Declarations {
      reads = 0;
      override async stat(path: string) {
        return path.endsWith("/child.d.ts") ? new VfsStat(1, true) : super.stat(path);
      }
      override async readFile(path: string) {
        if (path.endsWith("/index.d.ts")) return 'export * from "./child"';
        if (path.endsWith("/child.d.ts") && ++this.reads === 1) throw new Error("Read interrupted");
        return super.readFile(path);
      }
    }
    const vfs = new Retrying("Item");
    const load = () => getNodeModuleTypings("/main.vx", "pkg", { vfs });
    await assert.rejects(load, /Read interrupted/);
    const [first, second] = await Promise.all([load(), load()]);
    assert.ok(first?.declarations.length);
    assert.equal(first, second);
    assert.equal(vfs.reads, 2);
  });

  it("refreshes the file index and the combined ambient declarations on revision changes", async () => {
    const vfs = new Declarations("Before");
    const load = async () => {
      const project = await loadAmbientTypesForProject("/main.vx", ["pkg"], { vfs });
      const some = await getNodeModuleTypingsForImportNames("/main.vx", "pkg", new Set([vfs.symbol]), { vfs });
      return { modules: [...project.moduleDeclarations.keys()], declaration: some?.declarations[0] };
    };
    const before = await load();
    vfs.symbol = "After";
    vfs.revision++;
    const after = await load();
    assert.deepEqual(before.modules, ["Before"]);
    assert.deepEqual(after.modules, ["After"]);
    assert.ok(before.declaration && after.declaration);
    assert.notEqual(before.declaration, after.declaration);
  });
});
