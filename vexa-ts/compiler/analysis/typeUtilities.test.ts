import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { awaitedUtilityType } from "./typeUtilities";
import { builtinType, namedType, unionType } from "./types";

describe("awaitedUtilityType", () => {
  it("terminates on a recursive promise without dropping other union members", () => {
    const recursive = namedType("Promise");
    recursive.typeArguments = [recursive];
    const value = builtinType("string");
    const result = awaitedUtilityType(unionType([recursive, namedType("PromiseLike", [value])]));
    assert.deepEqual(result, unionType([recursive, value]));
  });

  it("unwraps the same promise on independent union branches", () => {
    const value = builtinType("number");
    const shared = namedType("Promise", [value]);
    const input = unionType([shared, namedType("PromiseLike", [shared])]);
    assert.equal(awaitedUtilityType(input), value);
  });
});
