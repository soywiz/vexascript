export interface ReadonlyBox<T> {
  readonly value: T;
}

export function computed<T>(compute: () => T): ReadonlyBox<T>;