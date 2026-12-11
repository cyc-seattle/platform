import { describe, it, expect } from "vitest";
import { checkCrewMember } from "../stacks/backend/crew-adults.cjs";

const now = new Date("2026-06-01T12:00:00Z");
const writer = { admin: false };
const birthdays: Record<string, string | null> = { adult: "1990-01-01", child: "2015-05-01", unknown: null };
const birthdayOf = async (id: string) => birthdays[id];

describe("the crew-adults hook", () => {
  it("lets a writer put someone on Crew whose date of birth shows they're 18 or over", async () => {
    const payload = { person_id: "adult" };
    expect(await checkCrewMember(payload, writer, birthdayOf, now)).toBe(payload);
    expect(await checkCrewMember({ person_id: { date_of_birth: "2008-06-01" } }, writer, birthdayOf, now)).toBeTruthy();
  });

  it("refuses a writer a child, or someone with no date of birth, on create or a change of person", async () => {
    for (const person_id of ["child", "unknown", { first_name: "New" }, { date_of_birth: "2008-06-02" }]) {
      await expect(checkCrewMember({ person_id }, writer, birthdayOf, now)).rejects.toThrow(/18 or over/);
    }
  });

  it("leaves an admin, and a change that keeps the person, alone", async () => {
    expect(await checkCrewMember({ person_id: "child" }, { admin: true }, birthdayOf, now)).toEqual({
      person_id: "child",
    });
    expect(await checkCrewMember({ website_bio: "Hi" }, writer, birthdayOf, now)).toEqual({ website_bio: "Hi" });
  });
});
