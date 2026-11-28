import { describe, it, expect } from "vitest";
import { familyPolicies, TEAM_REGISTRATION, teamPolicies } from "../stacks/backend/community-rules.ts";

describe("the Community rules by login", () => {
  const rules = familyPolicies.flatMap((policy) => policy.rules);

  it("let a household change whether it shares, display names, phones, and schools, and nothing else", () => {
    const writes = rules.filter((rule) => rule.action !== "read");
    expect(writes.map(({ collection, action, fields }) => ({ collection, action, fields }))).toEqual([
      { collection: "people", action: "update", fields: ["display_name", "phone", "school_id", "school"] },
      { collection: "households", action: "update", fields: ["share_contact"] },
    ]);
  });

  it("let anyone in a household, a child too, change the people in it", () => {
    const [people] = rules.filter((rule) => rule.collection === "people" && rule.action === "update");
    expect(people!.permissions).toEqual({
      household_id: {
        members: { _and: [{ id: { _eq: "$CURRENT_USER.person_id" } }, { id: { _nnull: true } }] },
      },
    });
  });

  it("let only an adult change whether the household shares", () => {
    const [households] = rules.filter((rule) => rule.collection === "households" && rule.action === "update");
    expect(JSON.stringify(households!.permissions)).toContain('{"date_of_birth":{"_lte":"$NOW(-18 years)"}}');
  });

  it("never let a family change an email, which links a login to a person", () => {
    const writes = rules.filter((rule) => rule.action !== "read");
    expect(writes.flatMap((rule) => rule.fields)).not.toContain("email");
  });

  it("never let a family change a date of birth or who's in a household", () => {
    const written = rules.filter((rule) => rule.action !== "read").flatMap((rule) => rule.fields);
    expect(written).not.toContain("date_of_birth");
    expect(written).not.toContain("household_id");
  });

  it("never use _none, which Directus refuses in a permission rule", () => {
    expect(JSON.stringify([...familyPolicies, ...teamPolicies])).not.toContain("_none");
  });

  it("give each policy at most one rule per collection and action, since Directus keeps only one", () => {
    for (const policy of [...familyPolicies, ...teamPolicies]) {
      const pairs = policy.rules.map((rule) => `${rule.collection}.${rule.action}`);
      expect(new Set(pairs).size, policy.name).toBe(pairs.length);
    }
  });

  it("give Community one read rule per collection, across its policies, so the query guard hides nothing from it", () => {
    const reads = rules.filter((rule) => rule.action === "read").map((rule) => rule.collection);
    expect(new Set(reads).size).toBe(reads.length);
  });

  it("match the signed-in user by their login's person, never by email, so each of a person's logins sees the same", () => {
    expect(JSON.stringify(rules)).toContain('{"id":{"_eq":"$CURRENT_USER.person_id"}}');
  });

  // Directus turns the _eq into IS NULL for a login with no person, which a LEFT JOIN matches.
  it("match no one for a login with no person", () => {
    const json = JSON.stringify(rules);
    const matches = json.split('{"id":{"_eq":"$CURRENT_USER.person_id"}}').length - 1;
    const guarded = json.split('{"id":{"_eq":"$CURRENT_USER.person_id"}},{"id":{"_nnull":true}}').length - 1;
    expect(matches).toBeGreaterThan(0);
    expect(guarded).toBe(matches);
    expect(JSON.stringify(rules)).not.toContain("$CURRENT_USER.email");
  });

  it("let a user read only their own login's person, so a page can find their row", () => {
    expect(rules.filter((rule) => rule.collection === "directus_users")).toEqual([
      {
        collection: "directus_users",
        action: "read",
        fields: ["id", "person_id"],
        permissions: { id: { _eq: "$CURRENT_USER" } },
      },
    ]);
  });
});

describe("the Team rules", () => {
  const rules = teamPolicies.flatMap((policy) => policy.rules);

  it("only read", () => {
    expect(rules.every((rule) => rule.action === "read")).toBe(true);
  });

  it("put someone on a team through a confirmed sign-up for a team's offering, for 12 months after it ends", () => {
    expect(TEAM_REGISTRATION).toEqual({
      _and: [
        { status: { _eq: "confirmed" } },
        { offering_id: { product_id: { programs: { program_group_id: { race_teams: { id: { _nnull: true } } } } } } },
        { offering_id: { _or: [{ ends_on: { _null: true } }, { ends_on: { _gte: "$NOW(-12 months)" } }] } },
      ],
    });
  });

  it("show an email or phone only for someone who chose to share", () => {
    const shown = rules.filter(
      (rule) => rule.collection === "people" && (rule.fields.includes("email") || rule.fields.includes("phone")),
    );
    expect(shown).toHaveLength(1);
    expect(JSON.stringify(shown[0]!.permissions)).toContain('"household_id":{"share_contact":{"_eq":true}}');
  });
});
