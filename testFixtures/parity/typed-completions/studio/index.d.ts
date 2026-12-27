/// <reference path="./modes/augment.d.ts" />
/// <reference path="./modes/more.d.ts" />
type Clock = { tick: number }
interface LiveOptions { live: boolean }
interface FileOptions { path: string }
declare class Events<E> {
  emit<K extends keyof E>(event: K, ...args: E[K]): this
}
declare class Mixer<Options> extends Events<{ frame: [position: number] }> {
  static clock: string
  clock: Clock
  options: Options
  configure(options?: Partial<Options>): void
}
declare class Live extends Mixer<LiveOptions> {}
declare class FileMixer extends Mixer<FileOptions> {}
export declare function mixer(): Live | FileMixer

declare class Slot<T> { value: T }
type Cells<T> = { [K in keyof T]: Slot<T[K]> }
declare class BaseGrid<C> { config: C }
declare class Grid<C> extends BaseGrid<C> {}
type GridView<C extends { cells: object }> = Grid<C> & {
  [K in keyof C["cells"]]: C["cells"][K]
} & {
  lock: () => Omit<GridView<C>, "lock">
}
export declare function grid(): GridView<{ cells: Cells<{ codes: [string, ...string[]] }> }>
import { Disk } from "./modes/disk"
import { Stream } from "./modes/stream"
export declare function select(): Disk | Stream

interface Location { pathname: string; state: number }
export declare function current(): Location
export declare function maybe(): Live | undefined

export declare function deck(): Studio.Extras

type Library = { albums: string }
type Source<T, K> = [K] extends [keyof T] ? Builder<T> : never
interface Builder<T> { compile(): Compiled }
interface Compiled { sql: string; parameters: ReadonlyArray<unknown> }
export declare function from<K extends keyof Library>(key: K): Source<Library, K>
