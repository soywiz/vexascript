import nodeBuiltins from "./node-builtins.json";

const modules = new Set(nodeBuiltins.prefixOnly);
for (const name of nodeBuiltins.bare) {
  modules.add(name);
  modules.add("node:" + name);
}

export function isNodeBuiltin(specifier: string): boolean {
  return modules.has(specifier);
}

/** Returns the specifier without the Node builtin `node:` prefix (no-op otherwise). */
export function stripNodeBuiltinPrefix(specifier: string): string {
  return specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
}

/**
 * The module-name candidates to try when resolving a Node builtin specifier
 * against ambient module declarations, since `@types/node` may register either
 * the prefixed (`node:path`) or bare (`path`) name.
 *
 * - For a `node:`-prefixed specifier: `[specifier, baseName]`.
 * - Otherwise: `[specifier]`, plus the `node:`-prefixed form when `bidirectional`
 *   is set (used where the bare name might only be registered under `node:`).
 */
export function nodeBuiltinSpecifierCandidates(
  specifier: string,
  options: { bidirectional?: boolean } = {}
): string[] {
  if (specifier.startsWith("node:")) {
    return [specifier, specifier.slice("node:".length)];
  }
  return options.bidirectional ? [specifier, `node:${specifier}`] : [specifier];
}
