const runtimeSections = ["dependencies", "optionalDependencies", "peerDependencies"];
const installSections = [...runtimeSections, "devDependencies"];

function dependencySection(manifest: unknown, section: string): Record<string, unknown> | undefined {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return undefined;
  const value = (manifest as Record<string, unknown>)[section];
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

// Later sections replace versions while retaining the original installation order.
export function runtimeDependencies(manifest: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const section of runtimeSections) {
    const dependencies = dependencySection(manifest, section);
    if (!dependencies) continue;
    for (const [name, version] of Object.entries(dependencies)) {
      if (typeof version === "string") result[name] = version;
    }
  }
  return result;
}

export function declaresDependency(manifest: unknown, name: string): boolean {
  return installSections.some((section) => {
    const dependencies = dependencySection(manifest, section);
    return !!dependencies && Object.prototype.hasOwnProperty.call(dependencies, name);
  });
}
