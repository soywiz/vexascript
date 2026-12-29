declare module "legacy-events" {
  import events = require("node:events");
  export = events;
}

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
  export type NonSharedBuffer = Buffer;
  export type PathLike = string | Buffer | URL;
  export type OpenMode = string;
  export type BufferEncoding = "hex" | "utf-8";
}

declare module "fs/promises" {
  import { Abortable } from "node:events";
  import { BufferEncoding, NonSharedBuffer, OpenMode, PathLike } from "node:fs";

  export interface FileHandle {}
  export function readFile(
    path: PathLike | FileHandle,
    options?: ({ encoding?: null | undefined, flag?: OpenMode | undefined } & Abortable) | null,
  ): Promise<NonSharedBuffer>;
  export function readFile(
    path: PathLike | FileHandle,
    options: ({ encoding: BufferEncoding, flag?: OpenMode | undefined } & Abortable) | BufferEncoding,
  ): Promise<string>;
}
