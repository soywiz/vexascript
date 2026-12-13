export type Input = string | { [key: string]: unknown }
export declare class Surface {
  accepts(value: Input): boolean
}