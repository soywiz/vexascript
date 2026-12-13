export type Kind = (typeof Kind)[keyof typeof Kind];
export const Kind = { Folder: 1, File: 2 } as const;
export function defaultKind(): Kind {
  return Kind.Folder;
}
