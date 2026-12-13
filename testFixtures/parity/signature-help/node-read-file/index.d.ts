declare module "node:events" {
  export interface Abortable {
    signal?: AbortSignal;
  }
  export interface AbortSignal {
    parent?: AbortSignal;
  }
}

declare module "node:fs" {
  export class Buffer {}
  export class URL {}
  export type PathLike = string | Buffer | URL;
  export type OpenMode = string;
}

declare module "fs/promises" {
  import { Abortable } from "node:events";
  import { OpenMode, PathLike } from "node:fs";

  export interface FileHandle {}
  export function readFile(
    path: PathLike | FileHandle,
    options: ({ encoding?: null | undefined, flag?: OpenMode | undefined } & Abortable) | null,
  ): Promise<Buffer>;
  export function readFile(
    path: PathLike | FileHandle,
    options: ({ encoding: string, flag?: OpenMode | undefined } & Abortable) | string,
  ): Promise<string>;
}
