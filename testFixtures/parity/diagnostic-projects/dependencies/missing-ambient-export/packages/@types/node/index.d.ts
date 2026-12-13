declare module "fs/promises" {
  export function readFile(path: string): Promise<string>;
}

declare module "node:fs/promises" {
  export * from "fs/promises";
}