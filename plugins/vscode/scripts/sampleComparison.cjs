// Prepare matching temporary workspaces for the VS Code extension host.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const projects = ["hono", "drizzle", "kysely", "effect", "zod"];

// Only the Zod sample needs these spelling changes. Both extensions get
// identical text and resolve its relative imports using their own suffix.
function commonSource(source) {
  return source
    .replace(/^(export (?:async )?)fun /gm, "$1function ")
    .replace(/^([ \t]*)val /gm, "$1const ")
    .replace(/(from "\.\/\w+)\.vx"/g, '$1"');
}

async function prepare() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vexa-comparison-"));
  const config = JSON.stringify({ compilerOptions: {
    strict: true, skipLibCheck: true, noEmit: true, module: "ESNext",
    target: "ES2022", moduleResolution: "bundler", types: [], lib: ["ES2022", "DOM"]
  } });
  for (const project of projects) {
    const sample = path.resolve(__dirname, "../../../samples", project);
    const modules = path.join(sample, "node_modules");
    await fs.access(modules);
    const files = project === "zod"
      ? (await fs.readdir(sample)).filter(file => file.endsWith(".vx"))
      : ["main.vx"];
    const sources = await Promise.all(files.map(async file =>
      commonSource(await fs.readFile(path.join(sample, file), "utf8"))
    ));
    for (const ext of ["vx", "ts"]) {
      const dir = path.join(root, ext, "samples", project);
      await fs.mkdir(dir, { recursive: true });
      await fs.symlink(modules, path.join(dir, "node_modules"), "junction");
      await fs.writeFile(path.join(dir, "tsconfig.json"), config);
      for (const [i, file] of files.entries()) {
        await fs.writeFile(path.join(dir, path.basename(file, ".vx") + "." + ext), sources[i]);
      }
    }
  }
  return root;
}

function selectSamples(samples, compare, requested) {
  const available = compare ? samples.filter(([id]) => projects.some(name => id === name + "/main")) : samples;
  if (compare && available.length !== projects.length) throw new Error("Missing comparison samples");
  if (!requested) return available;
  const sample = available.find(([id]) => id === requested);
  if (!sample) throw new Error("Unknown sample " + requested);
  return [sample];
}

module.exports = { commonSource, projects, selectSamples };
if (require.main === module) {
  prepare().then(console.log).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
