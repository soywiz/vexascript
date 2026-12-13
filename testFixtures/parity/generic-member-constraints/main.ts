class LabelCache<T extends { label: string }> {
  constructor(private cached: T | null) {}
  label(): string {
    return this.cached?.label.toUpperCase() ?? "missing";
  }
}
function labelOf<T extends { label: string }>(value: T): string {
  return value.label.toUpperCase();
}
console.log(new LabelCache({ label: "cached" }).label(), labelOf({ label: "direct" }));
