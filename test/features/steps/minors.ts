import { expect } from "vitest";
import { runClubspotSync } from "../syncs.ts";
import { clubspotRun, seedClass } from "./clubspot.ts";
import { forget, userFor } from "./logins.ts";
import { expectRefusal, onEachScenario, parameter, setThey, Step, theirSession, them } from "./index.ts";
import { admin, adminCreate, created, email, itemPath, key, newRow, runId } from "./rows.ts";

// A child's date of birth and contact details, which the CRM and Crew policies show only for an adult
// (cyc-seattle/platform#509). Every value here is made up.

const ADDRESS = { street: "1 Example Way", city: "Seattle", state: "WA", postal_code: "98101" };

/** A person's rows that hold their date of birth or contact details. */
interface Details {
  personId: string;
  participantId: string;
  pointId: string;
  emergencyLinkId: string;
  emergencyContactId: string;
  membershipId: string;
  email: string;
  pointValue: string;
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
    emergencyContactId: neighbor.id,
    membershipId: membership.id,
    email: contact.email,
    pointValue: point["value"] as string,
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

// A child's emergency contact links are held back whole, so the CRM answers as if there were none.
async function hidden(path: string) {
  const { status, body } = await (await theirSession()).request("GET", path);
  if (status !== 403) {
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.data, JSON.stringify(body)).toBeNull();
  }
}

Step("they don't see who the child's emergency contacts are", async () => {
  await hidden(`${itemPath("contacts", thePeople().child.emergencyLinkId)}?fields=id,contact_id,relationship_detail`);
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

Step("they change the parent's email", () => {
  expectRefusal(async () => {
    const { status, body } = await changeEmail(parent ?? expect.fail("No Given has made the parent."));
    expect(status, JSON.stringify(body)).toBe(403);
  });
});

Step("they put the child, or someone with no date of birth on file, on Crew", () => {
  expectRefusal(async () => {
    const { adult, child } = thePeople();
    const nobody = (await adminCreate("people", { first_name: "Nobody", last_name: `Test ${runId}` })).id;
    for (const personId of [child.personId, nobody]) {
      await refusedWrite("POST", "/items/crew_members", { person_id: personId });
    }
    // Nor by moving an adult's place on Crew to the child.
    const place = await adminCreate("crew_members", { person_id: adult.personId });
    await refusedWrite("PATCH", itemPath("crew_members", place.id), { person_id: child.personId });
    const kept = await (await admin()).ok("GET", `${itemPath("crew_members", place.id)}?fields=person_id`);
    expect(kept.person_id).toBe(adult.personId);
  });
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

/** The ids a list of people holds, or a refusal's status. */
async function listPeople(query: string): Promise<{ status: number; ids: string[] }> {
  const { status, body } = await (await theirSession()).request("GET", `/items/people?${query}`);
  return { status, ids: status === 200 ? body.data.map((item: { id: string }) => item.id) : [] };
}

let found: string[] = [];
onEachScenario(() => {
  found = [];
});

Step("they search people for the child's email", async () => {
  const { status, ids } = await listPeople(`search=${encodeURIComponent(thePeople().child.email)}&fields=id&limit=-1`);
  expect(status).toBe(200);
  found = ids;
});

Step("they look up who the child's emergency contact is a contact for", async () => {
  const { child } = thePeople();
  const filter = encodeURIComponent(JSON.stringify({ id: { _eq: child.emergencyContactId } }));
  const { status, body } = await (
    await theirSession()
  ).request("GET", `/items/people?filter=${filter}&fields=id,contact_for.subject_id,contact_for.relationship_type`);
  expect(status, JSON.stringify(body)).toBe(200);
  found = body.data.flatMap((item: { contact_for: { subject_id: string }[] }) =>
    item.contact_for.map((link) => link.subject_id),
  );
});

Step("they don't find the child", () => {
  expect(found).not.toContain(thePeople().child.personId);
});

Step("they look up the child's emergency contact by name through the link", async () => {
  await hidden(`${itemPath("contacts", thePeople().child.emergencyLinkId)}?fields=id,contact_id.first_name`);
});

const lists: Record<string, () => string> = {
  "people with the child's email": () =>
    `filter=${encodeURIComponent(JSON.stringify({ email: { _eq: thePeople().child.email } }))}&fields=id`,
  "people sorted by email": () => "sort=email&fields=id",
  "people grouped by date of birth": () => "groupBy[]=date_of_birth&aggregate[count]=*",
  "people with the child's extra email": () =>
    `filter=${encodeURIComponent(JSON.stringify({ contact_point_links: { value: { _eq: thePeople().child.pointValue } } }))}&fields=id`,
};
parameter("revealing", Object.keys(lists));
Step("they ask for {revealing}", (_, list: string) => {
  expectRefusal(async () => {
    const { status } = await listPeople(lists[list]!());
    expect(status, list).toBe(403);
  });
});

async function refused(collection: string, id: string, data: Record<string, unknown>) {
  const { status, body } = await (await theirSession()).request("PATCH", itemPath(collection, id), data);
  expect(status, `${collection}: ${JSON.stringify(body)}`).toBe(403);
}

Step("they move the child's extra email to the adult", () => {
  const { adult, child } = thePeople();
  expectRefusal(() => refused("contact_points", child.pointId, { person_id: adult.personId }));
});

Step("they move the child's Google Group membership to the adult", () => {
  const { adult, child } = thePeople();
  expectRefusal(() => refused("google_group_memberships", child.membershipId, { person_id: adult.personId }));
});

Step("they change the child's emergency contact into a parent", () => {
  expectRefusal(() => refused("contacts", thePeople().child.emergencyLinkId, { relationship_type: "guardian" }));
});

const duplicateFinding = (keeper: string, members: string[]) => ({
  source: "clubspot-sync",
  kind: "duplicate_person",
  subject: keeper,
  detail: `${members.length} people: ${members.join(", ")}`,
});

Step("they approve merging the child into the adult", () => {
  const { adult, child } = thePeople();
  expectRefusal(async () => {
    const finding = { ...duplicateFinding(adult.personId, [adult.personId, child.personId]), status: "approved" };
    const { status, body } = await (
      await theirSession()
    ).request("POST", "/items/audit_findings", {
      ...finding,
      fingerprint: `test-${runId}-forged`,
    });
    expect(status, JSON.stringify(body)).toBe(403);
  });
});

/** Their own person, which the Community policy shows its children's and household's details. */
async function theirPerson(): Promise<string> {
  const user = await (await admin()).ok("GET", `/users/${await them().userId()}?fields=person_id`);
  return user.person_id ?? expect.fail("Their login has no person.");
}

/** Directus answers 400 to a payload that fails a rule's validation, and 403 to a field the rule doesn't allow. */
async function refusedWrite(method: string, path: string, data: Record<string, unknown>) {
  const { status, body } = await (await theirSession()).request(method, path, data);
  expect([400, 403], `${path}: ${JSON.stringify(body)}`).toContain(status);
}

Step("they list themselves as the child's parent", () => {
  const { child } = thePeople();
  expectRefusal(async () => {
    const me = await theirPerson();
    await refusedWrite("POST", "/items/contacts", {
      subject_id: child.personId,
      contact_id: me,
      relationship_type: "guardian",
    });
    await refusedWrite("PATCH", itemPath("people", me), {
      contact_for: { create: [{ subject_id: child.personId, relationship_type: "guardian" }] },
    });
    // An emergency contact they may change, for an adult, can't become a parent link either.
    const { adult } = thePeople();
    const link = await adminCreate("contacts", {
      subject_id: adult.personId,
      contact_id: me,
      relationship_type: "emergency_contact",
    });
    await refusedWrite("PATCH", itemPath("contacts", link.id), {
      subject_id: child.personId,
      relationship_type: "guardian",
    });
    await refusedWrite("PATCH", itemPath("contacts", link.id), { relationship_type: "guardian" });
    await refusedWrite("PATCH", itemPath("people", adult.personId), {
      my_contacts: { update: [{ id: link.id, relationship_type: "guardian" }] },
    });
    const kept = await (await admin()).ok("GET", `${itemPath("contacts", link.id)}?fields=relationship_type`);
    expect(kept.relationship_type).toBe("emergency_contact");
  });
});

Step("they put themselves in the child's household", () => {
  const { child } = thePeople();
  expectRefusal(async () => {
    const household = await adminCreate("households", {});
    await (await admin()).ok("PATCH", itemPath("people", child.personId), { household_id: household.id });
    const me = await theirPerson();
    await refusedWrite("PATCH", itemPath("people", me), { household_id: household.id });
    await refusedWrite("PATCH", itemPath("households", household.id), { members: [child.personId, me] });
  });
});

let parent: string | undefined;
let mine: string | undefined;
onEachScenario(() => {
  parent = undefined;
  mine = undefined;
});

Step("the child's parent, with no date of birth on file", async () => {
  parent = (await adminCreate("people", { first_name: "Parent", last_name: `Twin ${runId}` })).id;
  await adminCreate("contacts", {
    subject_id: thePeople().child.personId,
    contact_id: parent,
    relationship_type: "guardian",
  });
});

Step("they give themselves the parent's name, and approve the finding that they're the parent twice", async () => {
  const they = them();
  mine = await theirPerson();
  // They're an adult, so only who has the login tells them apart.
  await (await admin()).ok("PATCH", itemPath("people", mine), { date_of_birth: "1980-01-01" });
  // They keep this user, and later scenarios get a CRM Writer with their own name.
  if (they.actor !== undefined) {
    const user = await userFor(they.actor);
    forget(they.actor);
    setThey({ session: async () => user.session, userId: async () => user.userId });
  }
  const renamed = await (
    await theirSession()
  ).request("PATCH", itemPath("people", mine), { first_name: "Parent", last_name: `Twin ${runId}` });
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  const theParent = parent ?? expect.fail("No Given has made the parent.");
  // As the Clubspot sync raises it, keeping them.
  findingId = (
    await adminCreate("audit_findings", {
      ...duplicateFinding(mine, [mine, theParent]),
      status: "open",
      fingerprint: key("parent-twin"),
    })
  ).id;
  const approved = await (
    await theirSession()
  ).request("PATCH", itemPath("audit_findings", findingId), { status: "approved" });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
});

Step("they still aren't the child's parent", async () => {
  const user = await (await admin()).ok("GET", `/users/${await them().userId()}?fields=person_id`);
  expect(user.person_id).toBe(mine);
  const links = await (
    await admin()
  ).ok(
    "GET",
    `/items/contacts?filter[subject_id][_eq]=${thePeople().child.personId}&filter[relationship_type][_eq]=guardian&fields=contact_id`,
  );
  expect(links).toEqual([{ contact_id: parent }]);
  const child = await read("people", thePeople().child.personId, ["date_of_birth"]);
  expect(child["date_of_birth"] ?? null).toBeNull();
});

let sailor: string | undefined;
let twin: string | undefined;
onEachScenario(() => {
  sailor = undefined;
  twin = undefined;
});
const theSailor = () => sailor ?? expect.fail("No Given has made the sailor.");

Step("a sailor with no date of birth on file", async () => {
  sailor = (await adminCreate("people", { first_name: "Sailor", last_name: `Twin ${runId}`, email: email("sailor") }))
    .id;
});

Step("they add someone with the sailor's name and an adult's date of birth", async () => {
  const { status, body } = await (
    await theirSession()
  ).request("POST", "/items/people?fields=id", {
    first_name: "Sailor",
    last_name: `Twin ${runId}`,
    date_of_birth: "1980-01-01",
  });
  expect(status, JSON.stringify(body)).toBe(200);
  twin = body.data.id as string;
  created.push({ collection: "people", id: twin });
  // As the Clubspot sync raises it, keeping the sailor, who has the Clubspot sign-ups.
  const finding = duplicateFinding(theSailor(), [theSailor(), twin]);
  findingId = (await adminCreate("audit_findings", { ...finding, status: "open", fingerprint: key("twin") })).id;
});

Step("they approve the finding that it's the sailor twice", async () => {
  const { status, body } = await (
    await theirSession()
  ).request("PATCH", itemPath("audit_findings", theFinding()), { status: "approved" });
  expect(status, JSON.stringify(body)).toBe(200);
});

Step("the Clubspot sync runs", async () => {
  const run = clubspotRun();
  await seedClass(run);
  await runClubspotSync(run.id("cmp"));
});

Step("the sailor still has no date of birth on file", async () => {
  const person = await (await admin()).ok("GET", `${itemPath("people", theSailor())}?fields=date_of_birth`);
  expect(person.date_of_birth).toBeNull();
  // Not merged: the run then resolves the made-up finding, and raises its own.
  await (await admin()).ok("GET", itemPath("people", twin ?? expect.fail("No When has added the twin.")));
});

let findingId: string | undefined;
onEachScenario(() => {
  findingId = undefined;
});
const theFinding = () => findingId ?? expect.fail("No Given has made a finding.");

Step("the Clubspot sync has found the adult twice", async () => {
  const { adult } = thePeople();
  const twin = await adminCreate("people", { first_name: "adult", last_name: `Test ${runId}` });
  const finding = duplicateFinding(adult.personId, [adult.personId, twin.id]);
  findingId = (await adminCreate("audit_findings", { ...finding, status: "open", fingerprint: `test-${runId}-twice` }))
    .id;
});

Step("they change the finding to list the child", () => {
  const { adult, child } = thePeople();
  expectRefusal(() =>
    refused("audit_findings", theFinding(), duplicateFinding(adult.personId, [adult.personId, child.personId])),
  );
});

Step("they can approve the finding", async () => {
  const { status, body } = await (
    await theirSession()
  ).request("PATCH", itemPath("audit_findings", theFinding()), {
    status: "approved",
  });
  expect(status, JSON.stringify(body)).toBe(200);
});

Step("they change the child's extra email", () => {
  expectRefusal(() => refused("contact_points", thePeople().child.pointId, { value: email("changed") }));
});

Step("they see the child's name", async () => {
  expect((await read("people", thePeople().child.personId, ["first_name"]))["first_name"]).toBe("child");
});

let form: string | undefined;
onEachScenario(() => {
  form = undefined;
});

Step("a Clubspot sign-up form with no date of birth", async () => {
  const participant = await adminCreate(
    "clubspot_participants",
    await newRow("clubspot_participants", {
      email: email("form"),
      phone: "+12065550126",
      ...ADDRESS,
      guardian_1_email: email("guardian"),
      emergency_1_phone: "+12065550127",
    }),
  );
  form = participant.id;
});

Step("they don't see the form's email, phone, address, or guardian and emergency answers", async () => {
  if (form === undefined) throw new Error("No Given has made the form.");
  const fields = ["email", "phone", "street", "city", "state", "postal_code", "guardian_1_email", "emergency_1_phone"];
  const item = await read("clubspot_participants", form, fields);
  for (const field of fields) expect(item[field] ?? null, field).toBeNull();
});
