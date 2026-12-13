declare module "url" {
  export class URL {
    constructor(input: string);
    readonly href: string;
    toString(): string;
  }
  import { URL as LocalURL } from "url";
  global {
    interface URL extends LocalURL {}
    var URL: typeof globalThis extends { onmessage: any; URL: infer T } ? T : typeof LocalURL;
  }
}
