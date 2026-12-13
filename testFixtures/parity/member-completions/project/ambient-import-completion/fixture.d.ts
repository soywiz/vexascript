declare module "node:fs/promises" {
          export type PathLike = string;
          export function readFile(path: PathLike, encoding?: string): Promise<string>;
        }
