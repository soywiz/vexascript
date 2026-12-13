declare module "fs" {
  export class Buffer {}
  export class URL {}
  export type PathLike = string | Buffer | URL;
  export type OpenMode = string;
}

declare module "node:fs" {
  export * from "fs";
}

declare module "node:events" {
  export interface Abortable {
    signal?: AbortSignal;
  }
  export interface AbortSignal {}
}

declare module "fs/promises" {
  import { Abortable } from "node:events";
  import { PathLike } from "node:fs";
  import { OpenMode } from "node:fs";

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

declare module "node:fs/promises" {
  export * from "fs/promises";
}