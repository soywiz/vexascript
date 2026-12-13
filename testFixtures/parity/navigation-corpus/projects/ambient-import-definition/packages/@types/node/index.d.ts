declare module "node:fs/promises" {
  export function readFile(path: string): Promise<string>;
}
