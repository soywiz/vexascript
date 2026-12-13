function load(enabled: boolean): Promise<string | null> {
  return Promise.resolve(enabled ? "loaded" : null);
}
function upper(enabled: boolean): Promise<string | null> {
  return load(enabled).then((value) => value === null ? null : value.toUpperCase());
}
async function main(): Promise<void> {
  console.log(await upper(true), await upper(false));
}
void main();
