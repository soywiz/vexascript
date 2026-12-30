import { describe, expect, it } from "../test/expect";
import { primitiveBox } from "./primitiveMembers";

describe("primitiveBox", () => {
  it("maps int to Number", () => {
    expect(primitiveBox("int")).toBe("Number");
  });

  it("maps number to Number", () => {
    expect(primitiveBox("number")).toBe("Number");
  });

  it("maps string to String", () => {
    expect(primitiveBox("string")).toBe("String");
  });

  it("maps boolean to Boolean", () => {
    expect(primitiveBox("boolean")).toBe("Boolean");
  });

  it("maps bigint to BigInt", () => {
    expect(primitiveBox("bigint")).toBe("BigInt");
  });

  it("maps long to BigInt", () => {
    expect(primitiveBox("long")).toBe("BigInt");
  });

  it("maps symbol to Symbol", () => {
    expect(primitiveBox("symbol")).toBe("Symbol");
  });

  it("returns null for unknown names", () => {
    expect(primitiveBox("void")).toBeNull();
    expect(primitiveBox("MyClass")).toBeNull();
  });
});
