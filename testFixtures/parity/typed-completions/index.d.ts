import * as core from "./core"
export interface Schema<T> extends core.Base<T> {
  transform<T>(item: T): T
  validate(value: T): T
  spa: (value: string) => boolean
  description?: string
  "data-id": number
}
export declare function schema(): Schema<string>

export declare class FormRequest<P, I> {
  param(key: string extends P ? never : P): string
  change<P>(item: P): P
  valid(): I
  add(data: {}): void
}
export declare class FormContext<P, I> {
  get req(): FormRequest<P, I>
}
export interface Route {
  <P extends string, I = number>(handler: (context: FormContext<P, I>) => string): string
}
export declare const route: Route
