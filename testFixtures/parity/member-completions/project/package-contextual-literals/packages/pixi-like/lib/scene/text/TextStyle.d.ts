export type TextStyleAlign = 'left' | 'center' | 'right' | 'justify';

export interface TextStyleOptions {
  align?: TextStyleAlign;
}

export declare class TextStyle {
  constructor(options?: Partial<TextStyleOptions>);
}