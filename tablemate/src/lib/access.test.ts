import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { accessMode, codeMatches, issuePass, passIsValid } from "./access";

describe("accessMode", () => {
  const prod = { NODE_ENV: "production" };
  it("locks a production server that has no usable code", () => {
    expect(accessMode(prod).kind).toBe("locked");
    expect(accessMode({ ...prod, TABLEMATE_ACCESS_CODE: "  " }).kind).toBe("locked");
    expect(accessMode({ ...prod, TABLEMATE_ACCESS_CODE: "short" }).kind).toBe("locked");
  });
  it("asks for the code when there is one, and stays open in development", () => {
    expect(accessMode({ ...prod, TABLEMATE_ACCESS_CODE: "meeple-roxo-42" }).kind).toBe("code");
    expect(accessMode({ NODE_ENV: "development" }).kind).toBe("open");
  });
});

describe("passes", () => {
  const code = "meeple-roxo-42";
  it("accepts its own passes until they expire", () => {
    const pass = issuePass(code, 1_000);
    expect(passIsValid(pass, code, 2_000)).toBe(true);
    expect(passIsValid(pass, code, 1_000 + 61 * 24 * 3600_000)).toBe(false);
  });
  it("rejects forged, stretched and outdated-code passes", () => {
    const pass = issuePass(code, 1_000);
    const [expires, sig] = pass.split(".");
    expect(passIsValid(`${Number(expires) + 1}.${sig}`, code, 2_000)).toBe(false);
    expect(passIsValid(pass, "a-new-code-now", 2_000)).toBe(false);
    for (const bad of [undefined, "", ".", "123", "abc.def", `${pass}.x`]) expect(passIsValid(bad, code, 2_000)).toBe(false);
  });
  it("forgives capitals and spaces, nothing else", () => {
    expect(codeMatches(" Meeple-Roxo-42 ", code)).toBe(true);
    expect(codeMatches("meeple-roxo-4", code)).toBe(false);
    expect(codeMatches("", code)).toBe(false);
  });
});
