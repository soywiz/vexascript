export function pick(find: (index: number) => string | null | undefined): string {
  return find(0) ?? "empty";
}

export function showOptions(): string {
  const explicit = pick(index => {
    if (index === 0) return null;
    if (index === 1) return undefined;
    return "label";
  });
  const implicit = pick(index => {
    if (index !== 0) return "label";
  });
  return explicit + " " + implicit;
}
