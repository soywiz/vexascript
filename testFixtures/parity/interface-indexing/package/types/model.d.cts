export interface Entry<T> { value: T }
export interface RecordModel<Input = string> extends Entry<Input> {
  nested: Entry<number>;
}
