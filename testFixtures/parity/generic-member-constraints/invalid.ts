function labelOf<T extends { label: string }>(value: T): string {
  return value.label.toFixed();
}
console.log(labelOf({ label: "direct" }));
