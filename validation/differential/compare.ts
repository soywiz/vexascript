import type { Trial } from "./generator";
import type { Snapshot } from "./compiler";
import { mismatch } from "./reduce";

export interface Oracle { type: string; exact?: string; errors: number[] }

export function compare(trial: Trial, ts: Snapshot, go: Snapshot, oracle?: Oracle): string[] {
  const differences: string[] = [];
  for (const key of ["tokens", "ast", "type", "issues", "code", "unchecked", "formatted", "stable"] as const) {
    const path = mismatch(ts[key], go[key], key);
    if (path) differences.push(path);
  }
  const valid = trial.validity === "valid";
  if (oracle && (oracle.errors.length === 0) !== valid) differences.push("oracle.validity");
  for (const [name, result] of [["ts", ts], ["go", go]] as const) {
    const error = result.issues.some(issue => issue.severity === "error");
    if (valid && (error || !result.code)) differences.push(name + ".rejectedValid");
    if (!valid && !error) differences.push(name + ".acceptedInvalid");
    if (result.formatted !== undefined && !result.stable) differences.push(name + ".stability");
    if (result.code !== result.unchecked) differences.push(name + ".unchecked");
    // TS only has number. Still compare precise int vs number between Vexa compilers above.
    if (valid && oracle && (result.type === "int" ? "number" : result.type) !== oracle.type &&
        (!oracle.exact || result.type !== oracle.exact)) {
      differences.push(name + ".oracleType");
    }
  }
  return differences;
}

// A syntax error, an empty compilation or a different checker error can
// produce the same differing JSON path. None is a useful reduction.
export function fingerprint(value: Snapshot): string {
  return JSON.stringify([
    Boolean(value.code), Boolean(value.type), Boolean(value.formatted),
    value.issues.map(issue => [issue.code, issue.message, issue.severity])
  ]);
}
