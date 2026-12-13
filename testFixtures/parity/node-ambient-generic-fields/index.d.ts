declare module "fs" {
  export interface StatsBase<T> {
    mtimeMs: T;
    isFile(): boolean;
  }
  export interface Stats extends StatsBase<number> {}
  export class Stats { private constructor(); }
  export function statSync(path: string): Stats;
}
