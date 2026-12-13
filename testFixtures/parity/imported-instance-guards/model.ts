export interface FormatOptions {
  caption: string;
  appendPeriod: boolean;
}
export class Word { text = "word"; }
export class Space { width = 4; }
export type Item = Word | Space;
export class Row { items: Item[] = [new Word(), new Space()]; }
