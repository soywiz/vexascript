export declare class Storage<T> {
  constructor(args: { entry: T });
  constructor(fallback: { defaultEntry: T });
}
export declare class Palette {
  constructor(color?: string);
  constructor(red: number, green: number, blue: number);
}
export declare class Choice {
  constructor(text: string);
  constructor(count: number);
}
