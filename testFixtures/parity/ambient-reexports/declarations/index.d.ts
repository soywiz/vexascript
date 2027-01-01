declare module "values" { export type LookupKey = number | string }
declare module "bridge" { export * from "loop"; export * from "values" }
declare module "loop" { export * from "bridge" }
declare module "facade" { export type { LookupKey as Key } from "bridge" }
declare module "scope" {
  import { Key } from "facade"
  export function read(key: Key): string
}
