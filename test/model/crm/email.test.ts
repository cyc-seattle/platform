import { describe, expect, it } from "vitest";
import { isValidEmail, normalizeEmail } from "../../../src/model/crm/email.ts";

describe("isValidEmail", () => {
  it.each(["a@example.com", " Planned@Example.com ", "first.last+tag@sub.example.org"])(
    "accepts %s",
    (email: string) => {
      expect(isValidEmail(email)).toBe(true);
    },
  );

  it.each(["206-555-0164", "Lastname", "the sailors@example.com", "123456789qq.com", "a..b@example.com", "N/A"])(
    "rejects %s",
    (email: string) => {
      expect(isValidEmail(email)).toBe(false);
    },
  );
});

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail(" Jane.Doe@Example.com ")).toBe("jane.doe@example.com");
  });
});
