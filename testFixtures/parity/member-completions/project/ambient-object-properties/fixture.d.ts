declare module "node:util" {
          export interface InspectOptions {
            showHidden?: boolean;
            depth?: number;
          }
          export function formatWithOptions(inspectOptions: InspectOptions, format?: any, ...param: any[]): string;
        }
