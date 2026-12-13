declare module "fs" {
  export class Buffer {}
  export class URL {}
  export type PathLike = string | Buffer | URL;
}

declare module "node:fs" {
  export * from "fs";
}

declare module "fs/promises" {
  import { PathLike } from "node:fs";

  export interface FileHandle {}
  export function readFile(path: PathLike | FileHandle): Promise<string>;
}

declare module "node:fs/promises" {
  export * from "fs/promises";
}