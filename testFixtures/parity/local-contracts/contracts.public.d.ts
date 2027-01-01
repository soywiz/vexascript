export interface Source { data: string }
export interface Output { out: string; map: Source }
export interface Options { color?: string }
export interface Plugin {
  name: "test";
  run(this: Options, x: string): Promise<Output | null>;
}
export type Factory = (options?: Options) => Plugin;
