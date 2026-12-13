import { format as initialValue, formatOptions } from "./format.ts";
export class Config {
  private readonly initialValue: string;
  constructor(value = initialValue("ready")) {
    this.initialValue = formatOptions({ value });
  }
  get(): string { return this.initialValue; }
}
