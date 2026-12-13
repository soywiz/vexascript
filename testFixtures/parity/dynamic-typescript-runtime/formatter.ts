import title from "./title.txt?text";
export function display(value: string): string {
  return `${title.trim()} ${value}`;
}
