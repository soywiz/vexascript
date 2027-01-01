import { readFile } from "node:fs/promises";
import type { PartialMessage, Plugin } from "esbuild";
import { vexascript as createTransform } from "./vitePlugin";
import type { VexaScriptPluginOptions, VexaScriptTransformError } from "./vitePlugin.public";

export function vexascript(options: VexaScriptPluginOptions = {}): Plugin {
  return {
    name: "vexascript",
    setup(build) {
      // Share a compiler session within a build. On a rebuild, even an
      // unchanged importer may depend on different declarations.
      let compiler: ReturnType<typeof createTransform>;
      build.onStart(() => { compiler = createTransform(options); });
      build.onLoad({ filter: /\.vx$/i, namespace: "file" }, async args => {
        if (args.suffix) return;
        const code = await readFile(args.path, "utf8");
        const warnings: PartialMessage[] = [];
        let diagnostic: VexaScriptTransformError | undefined;
        try {
          const result = await compiler.transform.call({
            error(error): never { diagnostic = error; throw error; },
            warn(text) { warnings.push({ text }); }
          }, code, args.path);
          if (!result) return;
          const map = Buffer.from(JSON.stringify(result.map)).toString("base64");
          return {
            contents: result.code + "\n//# sourceMappingURL=data:application/json;base64," + map,
            loader: "js", warnings
          };
        } catch (error) {
          if (!diagnostic) throw error;
          const loc = diagnostic.loc;
          const message: PartialMessage = { text: diagnostic.message };
          if (loc) {
            const lineText = code.split(/\r?\n/)[loc.line - 1] ?? "";
            message.location = {
              file: args.path, line: loc.line, lineText,
              column: Buffer.byteLength(lineText.slice(0, loc.column))
            };
          }
          return { errors: [message], warnings };
        }
      });
    }
  };
}

export default vexascript;
