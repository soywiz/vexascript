export interface Internal { id: string }
export declare const convert: {
  (value: string): number;
  <T>(value: T, count?: number): T[];
}
export declare function after(value: string): number
export declare const init: <T>(value: T) => {}
export declare const text: "{  }"
declare const attempt: number
export { attempt as try, type Internal as InternalAlias }
export type { Internal as MoreTypes }
