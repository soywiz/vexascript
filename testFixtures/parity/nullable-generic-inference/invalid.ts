function load(enabled: boolean): Promise<string | null> {
  return Promise.resolve(enabled ? "loaded" : null);
}
function upper(enabled: boolean): Promise<string | null> {
  return load(enabled).then((value) => value === null ? null : value.toUpperCase());
}
async function main(): Promise<void> {
  const value = await upper(true);
  if (value !== null) console.log(value.toFixed());
}
void main();
