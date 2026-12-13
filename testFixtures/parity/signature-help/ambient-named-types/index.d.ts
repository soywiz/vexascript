declare module "node:util" {
          export interface InspectOptions {
            colors?: boolean;
            depth?: number | null;
          }
          export function formatWithOptions(inspectOptions: InspectOptions, format?: any, ...param: any[]): string;
        }
