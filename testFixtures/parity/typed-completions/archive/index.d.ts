import { tools } from "./core"
export interface VinylCode { code: string }
export interface VinylLabel { label: string }
export interface VinylMaybe<T> { item: T }
export interface VinylPresent<T> { get(): T }
export interface VinylAlbum<S> {
  loosen(): VinylAlbum<{ [K in keyof S]: VinylMaybe<S[K]> }>
  tighten(): VinylAlbum<{ [K in keyof S]: VinylPresent<S[K]> }>
  tighten<M>(mask: M & Record<Exclude<keyof M, keyof S>, never>): VinylAlbum<{
    [K in keyof S]: K extends keyof M ? VinylPresent<S[K]> : S[K]
  }>
  tracks: S
  keep<M>(mask: M & Record<Exclude<keyof M, keyof S>, never>): VinylAlbum<tools.Flatten<Pick<S, Extract<keyof S, keyof M>>>>
}
export declare function record<S>(tracks: S): VinylAlbum<tools.Writable<S>>
export declare function code(): VinylCode
export declare function label(): VinylLabel

type VinylFields<T> = { [K in keyof T]: T[K] }
declare class VinylBuild<T> { info: { title: ""; value: T } }
type VinylMetadata<T extends { value: unknown; title: string }> = {
  title: T["title"]
  value: T["value"]
  required: T extends { required: true } ? true : false
  version: undefined
} & {}
type VinylSpec<T extends { value: unknown }, X> = T & {
  origin: "song"
  value: T["value"]
  version: "live" | undefined
} & X
declare class VinylEntry<T extends { value: unknown }, X = {}> {
  info: VinylSpec<T, X>
  value: T["value"]
}
declare class VinylSong<T extends { value: unknown }, X> extends VinylEntry<T, X & { format: "raw" }> {}
type VinylMake<T extends { value: unknown; title: string }, Mode> =
  Mode extends "song" ? VinylSong<VinylMetadata<T>, {}> : never
type VinylBuilders = Record<string, VinylBuild<unknown>>
type VinylCollection<S extends VinylBuilders> = {
  [K in keyof S & string]: VinylMake<Omit<S[K]["info"], "title"> & {
    title: S[K]["info"]["title"] extends "" ? K : S[K]["info"]["title"]
  }, "song">
}
type VinylColumns = Record<string, VinylEntry<{ value: unknown }>>
type VinylReadField<E extends VinylEntry<{ value: unknown }>> = E["info"]["value"] | null
type VinylRename<K, Names> = Names extends true ? never : K
type VinylOptional<K, E> = E extends VinylEntry<{ required: true; value: unknown }> ? never : K
type VinylRow<S extends VinylColumns, Mode, Config extends { names: boolean } = { names: false }> =
  VinylFields<Mode extends "input" ? {
    [K in keyof S & string as VinylOptional<K, S[K]>]?: VinylReadField<S[K]> | undefined
  } : {
    [K in keyof S & string as VinylRename<K, Config["names"]>]: VinylReadField<S[K]>
  }>
type VinylRead<T extends VinylTable<{ fields: VinylColumns }>> = VinylRow<T["info"]["fields"], "output">
type VinylInput<T extends VinylTable<{ fields: VinylColumns }>> = VinylRow<T["info"]["fields"], "input">
declare class VinylTable<T extends { fields: VinylColumns }> {
  info: { fields: T["fields"] }
  read: VinylRead<VinylTable<T>>
  input: VinylInput<VinylTable<T>>
}
declare class VinylMusic<T extends { fields: VinylColumns }> extends VinylTable<T> {}
type VinylLibrary<T extends { fields: VinylColumns }> =
  VinylMusic<T> & { [K in keyof T["fields"]]: T["fields"][K] }
export declare function library<S extends VinylBuilders>(keys: S): VinylLibrary<{ fields: VinylCollection<S> }>
export declare function count(): VinylBuild<number>
export declare function title(): VinylBuild<[string, ...string[]][number]>

type VinylKeys<K extends string> = { [P in K]: P }
export interface VinylOptions<T> { options: T }
export interface VinylBox<T> { unbox(): T }
export declare function flags(): VinylBox<VinylOptions<VinylKeys<"mono" | "stereo">>>
