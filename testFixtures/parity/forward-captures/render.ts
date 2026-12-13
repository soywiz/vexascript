export function render(): string {
  const label = (): string => suffix;
  function bracket(): string {
    return "[" + label() + rest + "]";
  }
  const suffix: string = "ready";
  const rest: string = "!";
  return bracket();
}
