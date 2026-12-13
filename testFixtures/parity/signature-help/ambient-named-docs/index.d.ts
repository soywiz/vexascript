declare module "node:fs/promises" {
          /**
           * Reads the entire contents of a file.
           */
          export function readFile(path: string): Promise<string>;
        }
