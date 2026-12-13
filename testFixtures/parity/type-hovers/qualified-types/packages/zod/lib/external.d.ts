export * as core from "./errors";

export interface ZType<Output> {
  parse(value: unknown): Output;
  _output: Output;
}

export interface ZString extends ZType<string> {
}

export interface ZNumber extends ZType<number> {
}

export type ZRawShape = { [key: string]: ZType<any> };
export interface ZObject<TShape extends ZRawShape> extends ZType<any> {
  shape: TShape;
}
export declare type TypeOf<T extends ZType<any>> = T["_output"];
export type { TypeOf as infer };

declare const stringType: () => ZString;
declare const numberType: () => ZNumber;
declare function objectType<TShape extends ZRawShape>(shape: TShape): ZObject<TShape>;
export declare const defaultSchema: ZObject<{ title: ZString }>;

export { stringType as string, numberType as number, objectType as object };