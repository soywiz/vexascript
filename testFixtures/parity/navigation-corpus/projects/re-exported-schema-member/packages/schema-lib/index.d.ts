export interface Schema {
  parse(value: string): string;
}
export type PublicSchema = Schema;
export declare const PublicUserSchema: PublicSchema;