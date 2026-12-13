export interface ZString {
  min(size: number): ZString;
}

export type infer<T extends ZString = ZString> = T;
declare const stringType: () => ZString;
export { stringType as string };