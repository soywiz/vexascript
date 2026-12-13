declare module "node:fs/promises" {
 export type BufferAlias = { length: number };
 export function readFile(path: string): Promise<BufferAlias>;
}
