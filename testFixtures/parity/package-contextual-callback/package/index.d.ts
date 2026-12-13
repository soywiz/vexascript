export interface Document { uri: string }
export interface BaseParams { textDocument: Document }
export interface Params extends BaseParams { line: number }
export interface Handler<P, R> {
  (params: P): R;
}
interface Value<T = unknown> {
  onRequest(handler: Handler<Params, T>): T;
}
export type Connection = Value<string>;
export function create(): Connection;
