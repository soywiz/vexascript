declare module "fs/promises" {
  export function writeFile(path: string, data: string): Promise<void>;
  export function readFile(path: string, encoding: string): Promise<string>;
}
