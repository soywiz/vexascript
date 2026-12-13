import parsed from "./settings.json";
import raw from "./settings.json?text";

export function check() {
  console.log(parsed.name, typeof raw, raw === '{"name":"ready"}\n');
}
