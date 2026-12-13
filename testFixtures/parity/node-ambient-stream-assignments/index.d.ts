declare namespace NodeJS {
  interface ReadableStream { readable: boolean; }
  interface WritableStream { writable: boolean; }
  interface ReadWriteStream extends ReadableStream, WritableStream {}
}
declare module "stream" {
  class Stream {}
  namespace Stream {
    class Duplex extends Stream implements NodeJS.ReadWriteStream {
      readable: boolean;
      writable: boolean;
    }
  }
  export = Stream;
}
declare module "net" {
  import * as stream from "node:stream";
  export class Socket extends stream.Duplex {}
}
declare module "tty" {
  import * as net from "node:net";
  export class ReadStream extends net.Socket {}
}
declare module "process" {
  import * as tty from "node:tty";
  global {
    var process: NodeJS.Process;
    namespace NodeJS {
      interface ReadStream extends tty.ReadStream {}
      interface Process {
        stdin: ReadStream & { fd: 0 };
      }
    }
  }
}
declare module "readline" {
  export function createInterface(options: { input: NodeJS.ReadableStream, crlfDelay?: number }): { close(): void };
}
