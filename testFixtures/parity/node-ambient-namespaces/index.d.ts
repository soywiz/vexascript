declare namespace NodeJS {
  interface Dict<T> { [key: string]: T | undefined }
}
declare module "stream" {
  export class Writable {
    write(data: string): void;
    end(): void;
  }
}
declare module "http" {
  import * as stream from "node:stream";
  export interface OutgoingHttpHeaders extends NodeJS.Dict<string> {
    date?: string;
  }
  export class OutgoingMessage extends stream.Writable {}
  export class ServerResponse extends OutgoingMessage {
    writeHead(status: number, headers: OutgoingHttpHeaders): void;
  }
}
