import { values } from "./api"
function size(items: number[]): number { return items.length }
export function count(): number { return size(values() ?? [1]) }
