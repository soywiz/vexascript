declare module "node:util" {
          /**
           * Formats a string using util-style placeholders.
           */
          export function format(value: string, inspectOptions?: { colors?: boolean }): string;
        }
