import { expect } from "vitest";
import { expectRefusal, onEachScenario, Step, theirSession } from "./index.ts";
import { adminCreate, email, itemPath, newRow, runId } from "./rows.ts";

// A child's date of birth and contact details, which the CRM and Crew policies show only for an adult
// (cyc-seattle/platform#509). Every value here is made up.

const ADDRESS = { street: "1 Example Way", city: "Seattle", state: "WA", postal_code: "98101" };

/** A person's rows that hold their date of birth or contact details. */
interface Details {
  personId: string;
  participantId: string;
  pointId: string;
  emergencyLinkId: string;
  membershipId: string;
}

let people: { adult: Details; child: Details } | undefined;
let lone: { personId: string } | undefined;
onEachScenario(() => {
  people = undefined;
  lone = undefined;
});

const yearsAgo = (years: number) => {
  const date = new Date();
  date.setFullYear(date.getFullYear() - years);
  return date.toISOString().slice(0, 10);
};

async function withDetails(name: string, dateOfBirth: string, groupId: string): Promise<Details> {
  const contact = { email: email(name), phone: "+12065550123", date_of_birth: dateOfBirth, ...ADDRESS };
  const personId = (await adminCreate("people", { first_name: name, last_name: `Test ${runId}`, ...contact })).id;
  const point = await adminCreate("contact_points", { ...(await newRow("contact_points")), person_id: personId });
  const neighbor = await adminCreate("people", await newRow("people", { first_name: "Neighbor" }));
  const link = await adminCreate("contacts", {
    subject_id: personId,
    contact_id: neighbor.id,
    relationship_type: "emergency_contact",
    relationship_detail: "Neighbor",
  });
  const participant = await adminCreate(
    "clubspot_participants",
    await newRow("clubspot_participants", {
      person_id: personId,
      ...contact,
      guardian_1_email: email("guardian"),
      emergency_1_phone: "+12065550124",
    }),
  );
  const membership = await adminCreate("google_group_memberships", {
    ...(await newRow("google_group_memberships")),
    group_id: groupId,
    person_id: personId,
  });
  return {
    personId,
    participantId: participant.id,
    pointId: point.id,
    emergencyLinkId: link.id,
    membershipId: membership.id,
  };
}

Step("an adult and a child, each with their details and a Clubspot sign-up form", async () => {
  const group = await adminCreate("google_groups", await newRow("google_groups"));
  people = {
    adult: await withDetails("adult", "1980-01-01", group.id),
    child: await withDetails("child", yearsAgo(10), group.id),
  };
});

function thePeople() {
  if (people === undefined) throw new Error("No Given has made the adult and the child.");
  return people;
}

const PERSON = ["date_of_birth", "email", "phone", "street", "city", "state", "postal_code"];

/** Each of a person's rows, with the fields that hold their date of birth or contact details. */
function reads(details: Details): [string, string, string[]][] {
  return [
    ["people", details.personId, PERSON],
    ["clubspot_participants", details.participantId, [...PERSON, "guardian_1_email", "emergency_1_phone"]],
    ["contact_points", details.pointId, ["value", "normalized"]],
    ["google_group_memberships", details.membershipId, ["email"]],
  ];
}

async function read(collection: string, id: string, fields: string[]): Promise<Record<string, unknown>> {
  const { status, body } = await (
    await theirSession()
  ).request("GET", `${itemPath(collection, id)}?fields=${["id", ...fields].join(",")}`);
  expect(status, `${collection}: ${JSON.stringify(body)}`).toBe(200);
  return body.data;
}

Step("they see the adult's date of birth, address, email, and phone", async () => {
  for (const [collection, id, fields] of reads(thePeople().adult)) {
    const item = await read(collection, id, fields);
    for (const field of fields) expect(item[field], `${collection}.${field}`).toBeTruthy();
  }
});

Step("they don't see the child's date of birth, address, email, or phone", async () => {
  for (const [collection, id, fields] of reads(thePeople().child)) {
    const item = await read(collection, id, fields);
    for (const field of fields) expect(item[field] ?? null, `${collection}.${field}`).toBeNull();
  }
});

Step("they see who the adult's emergency contacts are", async () => {
  const link = await read("contacts", thePeople().adult.emergencyLinkId, ["contact_id", "relationship_detail"]);
  expect(link["contact_id"]).toBeTruthy();
});

Step("they don't see who the child's emergency contacts are", async () => {
  const link = await read("contacts", thePeople().child.emergencyLinkId, ["contact_id", "relationship_detail"]);
  expect(link["contact_id"] ?? null).toBeNull();
  expect(link["relationship_detail"] ?? null).toBeNull();
});

Step("they see the adult's email", async () => {
  expect((await read("people", thePeople().adult.personId, ["email"]))["email"]).toBeTruthy();
});

Step("they don't see the child's email", async () => {
  expect((await read("people", thePeople().child.personId, ["email"]))["email"] ?? null).toBeNull();
});

async function changeEmail(personId: string) {
  return (await theirSession()).request("PATCH", itemPath("people", personId), { email: email("changed") });
}

Step("they change the child's email", () => {
  expectRefusal(async () => {
    const { status, body } = await changeEmail(thePeople().child.personId);
    expect(status, JSON.stringify(body)).toBe(403);
  });
});

Step("they can change the adult's email", async () => {
  const { status, body } = await changeEmail(thePeople().adult.personId);
  expect(status, JSON.stringify(body)).toBe(200);
});

async function withoutBirthday(name: string) {
  const personId = (
    await adminCreate("people", {
      first_name: name,
      last_name: `Test ${runId}`,
      email: email(name),
      phone: "+12065550125",
    })
  ).id;
  lone = { personId };
  return personId;
}

Step("a parent with no date of birth on file", async () => {
  const parentId = await withoutBirthday("parent");
  const child = await adminCreate("people", await newRow("people", { first_name: "Sailor" }));
  await adminCreate("contacts", { subject_id: child.id, contact_id: parentId, relationship_type: "guardian" });
});

Step("someone on Crew with no date of birth on file", async () => {
  await adminCreate("crew_members", { person_id: await withoutBirthday("coach") });
});

Step("they see their email and phone", async () => {
  if (lone === undefined) throw new Error("No Given has made the person.");
  const item = await read("people", lone.personId, ["email", "phone"]);
  expect(item["email"]).toBeTruthy();
  expect(item["phone"]).toBeTruthy();
});
