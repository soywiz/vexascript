export interface Item { name: string }
export function loadItem(): Item {
  return { name: "ready" };
}
export type ItemName = string;
