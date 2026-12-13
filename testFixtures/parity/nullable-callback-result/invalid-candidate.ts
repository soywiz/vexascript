import { pick } from "./candidate";

export function showOptions(): string {
  return pick(index => {
    if (index === 0) return null;
    if (index === 1) return undefined;
    return 7;
  });
}
