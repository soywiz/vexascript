export interface Component<P = {}, S = {}> {
  state: Readonly<S>;
}

export abstract class Component<P, S> {
  constructor(props?: P, context?: any);
  state: Readonly<S>;
  setState<K extends keyof S>(
    state:
      | ((prevState: Readonly<S>, props: Readonly<P>) => Pick<S, K> | Partial<S> | null)
      | (Pick<S, K> | Partial<S> | null),
    callback?: () => void
  ): void;
  abstract render(): any;
}