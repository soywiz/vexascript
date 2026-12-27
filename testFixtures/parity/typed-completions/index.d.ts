import * as core from "./core"
export interface Schema<T> extends core.Base<T> {
  transform<T>(item: T): T
  validate(value: T): T
  spa: (value: string) => boolean
  description?: string
  "data-id": number
}
export declare function schema(): Schema<string>

export declare class FormRequest<P, I> {
  param(key: string extends P ? never : P): string
  change<P>(item: P): P
  valid(): I
  add(data: {}): void
}
export declare class FormContext<P, I> {
  get req(): FormRequest<P, I>
}
export interface Route {
  <P extends string, I = number>(handler: (context: FormContext<P, I>) => string): string
}
export declare const route: Route

export interface Fluent<T> {
  trim(): this
  wrap(): Envelope<this>
  refine(fn: (item: T, index: number) => boolean): this
}
export interface Envelope<T> { inner: T }
export interface TextField extends Fluent<string> { maxLength: number }
export declare function textField(): TextField

export interface Boxed<T> { value: T }
export type Mutable<T> = { -readonly [K in keyof T]: T[K] }
export type Selected<T extends string> = { [K in T]: K }
export declare function choices<const T extends readonly string[]>(values: T): Boxed<Selected<T[number]>>
export declare function keys<T>(input: T): Boxed<keyof T>
export declare function mutable<T>(input: T): Boxed<Mutable<T>>
export declare function settings(): Boxed<{ out: {}, name: string }>
export declare function literal<const T extends readonly string[]>(values: T): Boxed<T[number]>
export declare function pick<T, K>(input: T, keys: K): Boxed<Pick<Mutable<T>, Extract<keyof T, keyof K>>>
export declare function qualified<T>(input: T): Boxed<core.Mutable<T>>
export declare function options(): Boxed<core.Config>
export declare function labels<const T extends readonly string[]>(values: T): Boxed<core.Labels<T[number]>>
export interface Callbacks<T> { run(callback: (item: Boxed<T>, index: Boxed<number>) => Promise<void>): void }
export declare function callbacks(): Callbacks<number>

export interface Model<T, C> {
  copy(): Model<T, C>
  wrap(): Envelope<this>
  fields: T
  config: C
}
export declare function model<T>(input: T): Model<core.Mutable<T>, core.Config>

export interface Main<I extends core.Info<string>> extends core.Root<I> { raw: I["value"] }
export interface Combined extends Main<core.Info<string>>, core.Side<string> {}
export declare function combined(): Combined

export type Empty = {}
export type Path<Base extends string, S extends string> = Base extends "/" ? S : Base
export declare class PathContext<P, I extends {out?: object}> {
  get req(): FormRequest<P, I["out"]>
}
export interface Routed<B extends string> {
  <S extends string, P extends Path<B, S>, I extends {out?: object} = Empty>(path: S, handler: (context: PathContext<P, I>) => string): string
}
export declare const routed: Routed<"/">
export declare function direct<S extends string>(path: S, handler: (context: FormContext<S, number>) => string): string

export declare class Registry<T> { version: string }
export declare class Store<T> extends Registry<T> {}
export type WithItems<T extends { items: object }> = Store<T> & {
  [K in keyof T["items"]]: T["items"][K]
} & { clear: () => void }
export interface StoreFactory {
  <T extends object>(label: string, items: T, reset?: boolean): WithItems<{ items: T }>
}
export declare const store: StoreFactory
export * as tools from "./tools"

export interface Pair<A, B> { first: A; second: B }
export interface Select<DB, T> { source: DB; name: T }
export declare class Query<DB> {
  table<T extends keyof DB>(name: T): Select<DB, T>
  row: DB
}
export declare class Directory<Schema> extends Query<Schema> {
  #private;
  inspect(): Schema
  pair<T>(tag: T): Pair<Schema, T>
  $extendTables<T>(tag: T): Pair<Schema, T>
}
