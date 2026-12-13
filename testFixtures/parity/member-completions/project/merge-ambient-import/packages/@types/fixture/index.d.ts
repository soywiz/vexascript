declare module "fs/promises" {
  export function readFile(path: string): Promise<string>;
  export function readdir(path: string): Promise<string[]>;
}
