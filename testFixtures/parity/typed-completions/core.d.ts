export * from "./base"
export type Mutable<T> = { -readonly [K in keyof T]: T[K] }
export type Labels<T extends string> = { [K in T]: K }
export type Config = { out: {}, in: {} }
export interface Info<T> { value: T }
export interface Root<I> { info: I }
export interface Side<T> extends Root<Info<T>> {}
