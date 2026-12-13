const Kind = { Folder: 1, File: 2 } as const;
type Kind = (typeof Kind)[keyof typeof Kind];
export { Kind };
