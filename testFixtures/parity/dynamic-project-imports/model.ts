export function open(title: string): { title: string } {
  return { title };
}
export function format(options?: { label?: string }): string {
  return options?.label ?? "default";
}
