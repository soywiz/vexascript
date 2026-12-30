import { count } from "./use"
import { Item } from "./model"
export function items(): Item[] { return [new Item("ok")] }
export function run(): number { return count() }
