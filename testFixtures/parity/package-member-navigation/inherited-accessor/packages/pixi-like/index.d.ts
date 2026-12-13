export type TextString = string | number;

export declare abstract class AbstractText {
  set text(value: TextString);
  get text(): string;
}

export interface Text extends AbstractText {
}

export declare class Text extends AbstractText {
  constructor();
}