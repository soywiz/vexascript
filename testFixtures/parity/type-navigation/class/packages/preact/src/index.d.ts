export interface Component<P = {}, S = {}> {
  state: Readonly<S>;
}

export abstract class Component<P, S> {
  constructor(props?: P, context?: any);
  state: Readonly<S>;
  static getDerivedStateFromProps?(props: Readonly<P>, state: Readonly<S>): Partial<S> | null;
  setState<K extends keyof S>(state: Pick<S, K> | Partial<S> | null, callback?: () => void): void;
}