import { items } from "./api"
export function count(): number {
  const values = items()
  for (const value of values) console.log(value.name.length)
  return values[0]?.name.length ?? 0
}
