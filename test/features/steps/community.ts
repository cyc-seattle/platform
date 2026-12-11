import { randomInt, randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { DirectusSession } from "../directus.ts";
import { expectRefusal, onEachScenario, parameter, setThey, Step, theirSession } from "./index.ts";
import { createUser, hasRole, linkLogin, type User } from "./logins.ts";
import { admin, adminCreate, email, itemPath, key, newRow, runId } from "./rows.ts";
import { newCamp, newProgram, signUp, type Camp, type Program, type Season } from "./teams.ts";

// The season a family's scenario stands in: camps, rosters, sailors, and the people who sign in. Each
// scenario builds its own, so a Given says everything its Then depends on. A `Team` is a program's
// class in a Clubspot camp, and its offering, which is a team only if the program is marked as one.

type Row = Record<string, unknown>;
type Team = Program;

const yearsAgo = (years: number) => {
  const date = new Date();
  date.setUTCFullYear(date.getUTCFullYear() - years);
  return date.toISOString().slice(0, 10);
};
const ADULT = yearsAgo(40);
const CHILD = yearsAgo(12);

interface Person {
  id: string;
  email: string;
  phone?: string;
  /** Their household, which the Clubspot sync would make from the same parent links. */
  householdId?: string;
  /** Their registration on the scenario's team, if they sail on it. */
  registrationId?: string;
  entryId?: string;
  participantId?: string;
  medicalProfileId?: string;
  guardian?: Person;
  user?: User;
}

interface Scene {
  camps: Partial<Record<Season, Camp>>;
  team?: Team;
  /** People by the label the steps call them: "the child", "the teammate", and so on. */
  people: Record<string, Person[]>;
  /** What the last read returned. */
  rows: Row[];
  /** The rows each search in a probe returned: the real value's, then, for a search, no one's. */
  probes: Row[][];
  baseline: Set<unknown>;
  statuses: number[];
  /** The programs and people the roster page read. */
  roster: { programs: Row[]; people: Row[] };
  /** The person who signed in. */
  me?: Person;
}

const newScene = (): Scene => ({
  camps: {},
  people: {},
  rows: [],
  probes: [],
  baseline: new Set(),
  statuses: [],
  roster: { programs: [], people: [] },
});
let scene = newScene();
onEachScenario(() => {
  scene = newScene();
});

function the(label: string): Person {
  const person = scene.people[label]?.at(-1);
  if (!person) {
    throw new Error(`This scenario has no ${label}.`);
  }
  return person;
}

function call(label: string, person: Person): Person {
  (scene.people[label] ??= []).push(person);
  return person;
}

async function camp(season: Season): Promise<Camp> {
  return (scene.camps[season] ??= await newCamp(season));
}

/** A program in a camp of `season`, which is a team if `team` is set. */
async function team(season: Season = "running", options: { team?: boolean } = {}): Promise<Team> {
  return newProgram(await camp(season), options);
}

/** The scenario's team, made on first use. */
async function theTeam(): Promise<Team> {
  return (scene.team ??= await team());
}

async function person(name: string, dateOfBirth: string | null, fields: Row = {}): Promise<Person> {
  const address = email(name);
  const { id } = await adminCreate("people", {
    first_name: name,
    last_name: `Test ${runId}`,
    email: address,
    date_of_birth: dateOfBirth,
    ...fields,
  });
  return { id, email: address, ...(typeof fields["phone"] === "string" && { phone: fields["phone"] }) };
}

/**
 * Puts `who` in a household, as the Clubspot sync would from the same sign-ups and parent links: an
 * existing one by its id, or a new one with its answer to the sharing question. Only once they're
 * signed up or linked, and a new household in the same request, since a sync run in between would
 * take out someone who's neither, and delete a household no one is in. That sync deletes a household
 * once the run's people are gone, so it isn't cleaned up here.
 */
async function joinHousehold(who: Person, home: string | { share_contact: boolean | null }): Promise<void> {
  const householdId = typeof home === "string" ? home : randomUUID();
  const household_id = typeof home === "string" ? home : { id: householdId, ...home };
  await (await admin()).ok("PATCH", `/items/people/${who.id}`, { household_id });
  who.householdId = householdId;
}

/** Registers `sailor` for `on`, with their answer to the sharing question. */
async function register(sailor: Person, on: Team, share: boolean | null): Promise<Person> {
  return { ...sailor, ...(await signUp(sailor.id, on, share)) };
}

/** A sailor in a household of their own, whose answer counts for the household. */
async function sailor(
  name: string,
  on: Team,
  {
    share = null,
    dateOfBirth = CHILD,
    fields = {},
  }: { share?: boolean | null; dateOfBirth?: string | null; fields?: Row },
): Promise<Person> {
  const sailing = await register(await person(name, dateOfBirth, fields), on, share);
  await joinHousehold(sailing, { share_contact: share });
  const medical = await adminCreate("medical_profiles", { id: randomUUID(), person_id: sailing.id, allergies: "none" });
  return { ...sailing, medicalProfileId: medical.id };
}

async function guardianOf(
  child: Person,
  { dateOfBirth = ADULT, share = null }: { dateOfBirth?: string | null; share?: boolean | null } = {},
): Promise<Person> {
  const guardian = await person("guardian", dateOfBirth);
  await adminCreate("contacts", { subject_id: child.id, contact_id: guardian.id, relationship_type: "guardian" });
  await joinHousehold(guardian, child.householdId!);
  if (share !== null) {
    await (await admin()).ok("PATCH", `/items/households/${child.householdId}`, { share_contact: share });
  }
  child.guardian = guardian;
  return guardian;
}

/**
 * Gives `who` a user on `role`, matched to their person by email, and makes them "they". Links their
 * person to the login, as the group-policies hook would.
 */
async function signIn(who: Person, role = "Community", typed = who.email): Promise<Person> {
  who.user = await createUser(typed, role);
  if (who.id !== "") {
    await linkLogin(who.user.userId, who.id);
  }
  scene.me = who;
  actAs(who);
  return who;
}

function actAs(who: Person): void {
  setThey({
    session: async () => who.user!.session,
    userId: async () => who.user!.userId,
  });
}

async function asThe(label: string): Promise<DirectusSession> {
  const { user } = the(label);
  if (!user) {
    throw new Error(`The scenario's ${label} doesn't sign in.`);
  }
  return user.session;
}

async function aGuardian(role: string, on?: Team): Promise<Person> {
  if (on) scene.team = on;
  const child = call("the child", await sailor("child", await theTeam(), {}));
  const guardian = call("the parent", await guardianOf(child));
  await signIn(guardian, role);
  return guardian;
}

async function aTeammate(
  options: { share?: boolean | null; dateOfBirth?: string | null; fields?: Row },
  label = "the teammate",
): Promise<Person> {
  return call(label, await sailor("teammate", await theTeam(), options));
}

// Givens: who signs in, and who sails with them.

for (const text of [
  "a parent whose child is signed up for a program",
  "a parent whose child is signed up for a program that isn't a team",
]) {
  Step(text, () => aGuardian("Community"));
}
Step("a parent in the CRM whose child is signed up for a program", async () => {
  const child = call("the child", await sailor("child", await theTeam(), {}));
  call("the parent", await guardianOf(child));
});
Step("they sign in, typing their email in capitals", async () => {
  const guardian = the("the parent");
  await signIn(
    guardian,
    "Community",
    guardian.email.replace(/^[^@]+/, (local) => local.toUpperCase()),
  );
});

// The teammate is an adult wherever their age doesn't matter, so their own email is shareable.
Step("another sailor in the program", () => aTeammate({ share: true, dateOfBirth: ADULT }));
Step("another sailor in the program who chose to share, and their parent", async () => {
  const sailing = await aTeammate({ share: true }, "the sailor");
  call("the sailor's parent", await guardianOf(sailing, { share: true }));
});
Step("a teammate who hasn't answered the sharing question, and their parent", async () => {
  const teammate = await aTeammate({ share: null, fields: { phone: phone() } });
  call("the teammate's parent", await guardianOf(teammate));
});
Step("an adult sailor signed up for a program", async () => {
  await signIn(call("the sailor", await sailor("adult", await theTeam(), { share: true, dateOfBirth: ADULT })));
});
Step("a sailor with no date of birth on file, signed up for a program", async () => {
  await signIn(call("the sailor", await sailor("adult", await theTeam(), { share: true, dateOfBirth: null })));
});
Step("a child who has signed in, and their parent", async () => {
  const child = call("the child", await sailor("child", await theTeam(), {}));
  call("the parent", await guardianOf(child));
  await signIn(child);
});
Step("a user with the Community role whose email isn't in the CRM", async () => {
  await signIn({ id: "", email: email("nobody") });
});

/** A phone number unique to the run, so a search on it can't match anyone else's. */
const phone = () => `+1206${String(randomInt(10_000_000)).padStart(7, "0")}`;

/** A volunteer with a term in a position on the race team the scenario's program is in. */
async function aVolunteer(positionId: string, endsOn: string | null): Promise<void> {
  const raceTeam = await adminCreate("race_teams", await newRow("race_teams"));
  const { programId: program } = await theTeam();
  await (await admin()).ok("PATCH", itemPath("programs", program), { program_group_id: raceTeam["program_group_id"] });
  const volunteer = call("the volunteer", await person("volunteer", null));
  const member = await adminCreate("crew_members", { person_id: volunteer.id });
  await adminCreate("crew_terms", {
    crew_member_id: member.id,
    position_id: positionId,
    race_team_id: raceTeam.id,
    ends_on: endsOn,
  });
  await signIn(volunteer);
}

const PARENT_COORDINATOR = "Parent Coordinator";

/** Every run shares one Parent Coordinator position, as CSC has one. */
async function parentCoordinator(): Promise<string> {
  const filter = encodeURIComponent(JSON.stringify({ name: { _eq: PARENT_COORDINATOR } }));
  const [existing] = await (await admin()).ok("GET", `/items/crew_positions?filter=${filter}&limit=1`);
  return existing?.id ?? (await (await admin()).ok("POST", "/items/crew_positions", { name: PARENT_COORDINATOR })).id;
}

Step("a Parent Coordinator for a race team", async () => aVolunteer(await parentCoordinator(), null));
Step("a family member who is on race committee for a race team", async () => {
  const position = await adminCreate("crew_positions", { name: `Race committee ${key("position")}` });
  await aVolunteer(position.id, null);
  await aTeammate({ share: true, dateOfBirth: ADULT }, "the sailor");
});
for (const text of [
  "a sailor in the program who hasn't answered the sharing question, and their parent",
  "a sailor in a program who hasn't answered the sharing question, and their parent",
]) {
  Step(text, async () => {
    const sailing = await aTeammate({ share: null }, "the sailor");
    call("the sailor's parent", await guardianOf(sailing));
  });
}

// Teams. The group-policies hook makes a family Team once their child is on one.

async function aTeam(season: Season = "running"): Promise<Team> {
  return team(season, { team: true });
}

Step("a parent whose child is on a team", async () => {
  const parent = await aGuardian("Community", await aTeam());
  await hasRole(parent.user!.userId, "Team");
});
Step("a parent whose child's last time on a team ended 13 months ago", async () => {
  await aGuardian("Community", await aTeam("lapsed"));
});
Step("a sailor who is only on another team", async () => {
  call("the sailor", await sailor("sailor", await aTeam(), {}));
});
Step("a sailor who is only in a program that isn't a team", async () => {
  call("the sailor", await sailor("sailor", await team(), {}));
});
Step("a sailor whose last time on a team ended a month ago", async () => {
  call("the sailor", await sailor("sailor", await aTeam("ended"), {}));
});
Step("a sailor whose last time on a team ended 13 months ago", async () => {
  call("the sailor", await sailor("sailor", await aTeam("lapsed"), {}));
});
Step("an adult teammate who chose to share", () => aTeammate({ share: true, dateOfBirth: ADULT }));
Step("an adult teammate who chose not to share", () => aTeammate({ share: false, dateOfBirth: ADULT }));
Step("a teammate who is a child, and their parent, who chose to share", async () => {
  const teammate = await aTeammate({ share: true });
  call("the teammate's parent", await guardianOf(teammate, { share: true }));
});
Step(
  "a teammate who is a child, with an email and phone of their own, and their parent, who chose to share",
  async () => {
    // Their household's answer is yes, so only their age hides their email and phone.
    const teammate = await aTeammate({ share: true, fields: { phone: phone() } });
    call("the teammate's parent", await guardianOf(teammate, { share: true }));
  },
);
Step("a teammate with no date of birth on file, and an email and phone of their own", async () => {
  await aTeammate({ share: true, dateOfBirth: null, fields: { phone: phone() } });
});

const SCHOOL = "Example Middle School";

Step("a teammate with a school on file, and their parent, who has one on file too", async () => {
  const teammate = await aTeammate({ fields: { school: SCHOOL } });
  const parent = call("the teammate's parent", await guardianOf(teammate));
  await (await admin()).ok("PATCH", `/items/people/${parent.id}`, { school: SCHOOL });
});

/** A Google Group, archived so gsuite-sync's discovery and membership passes leave it alone. */
async function aGoogleGroup(): Promise<string> {
  return (await adminCreate("google_groups", { id: randomUUID(), email: email("group"), archived: true })).id;
}

let groupId: string;
let programId: string;
/** The race team the scenario's team program is in. */
async function theRaceTeam(): Promise<string> {
  programId = (await theTeam()).programId;
  const { program_group_id: programGroupId } = await (await admin()).ok("GET", itemPath("programs", programId));
  const filter = `filter[program_group_id][_eq]=${programGroupId}&fields=id`;
  const [raceTeam] = (await (await admin()).ok("GET", `/items/race_teams?${filter}`)) as { id: string }[];
  return raceTeam!.id;
}

Step("the team has a Google Group", async () => {
  const raceTeam = await theRaceTeam();
  groupId = await aGoogleGroup();
  await (await admin()).ok("PATCH", itemPath("race_teams", raceTeam), { google_group_id: groupId });
});

/** `who`, on Crew, with a term on the scenario's race team as Parent Coordinator, ending `endsOn`. */
async function coordinator(who: string, endsOn: string | null): Promise<void> {
  const raceTeam = await theRaceTeam();
  const holder = call(who, await person(who.replaceAll(" ", "-"), ADULT));
  const member = await adminCreate("crew_members", { person_id: holder.id });
  await adminCreate("crew_terms", {
    crew_member_id: member.id,
    position_id: await parentCoordinator(),
    race_team_id: raceTeam,
    ends_on: endsOn,
  });
}

Step("the team has a Parent Coordinator, and one whose term ended", async () => {
  await coordinator("the Parent Coordinator", null);
  await coordinator("the past Parent Coordinator", new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
});
Step("a Google Group that isn't a team's", async () => {
  groupId = await aGoogleGroup();
});

// Whens: what they look at, or change.

// Every row, past Directus's default of 100: Crew and Team read rows other runs left too.
async function read(session: DirectusSession, collection: string, query = "?limit=-1"): Promise<Row[]> {
  const { status, body } = await session.request("GET", `/items/${collection}${query}`);
  return status === 200 ? body.data : [];
}

const ids = (rows: Row[]) => new Set(rows.map((row) => row["id"]));

Step("they look at the roster", async () => {
  scene.rows = await read(await theirSession(), "people");
});
Step("they look up medical information", async () => {
  scene.rows = await read(await theirSession(), "medical_profiles");
});
Step("they look up who each sailor's parents are", async () => {
  scene.rows = await read(await theirSession(), "contacts");
});
Step("they look up the teammate's registration", async () => {
  const session = await theirSession();
  const { id, participantId } = the("the teammate");
  scene.rows = [
    ...(await read(session, "registrations", `?filter[person_id][_eq]=${id}`)),
    ...(await read(session, "clubspot_registrations", `?filter[participant_id][_eq]=${participantId}`)),
    ...(await read(session, "clubspot_participants", `?filter[id][_eq]=${participantId}`)),
  ];
});

Step("they look up the teams", async () => {
  const fields = "id,program_group_id.race_teams.google_group_id.email,product_id.program_area_id.name";
  scene.rows = await read(await theirSession(), "programs", `?fields=${fields}&filter[id][_eq]=${programId}`);
});
Step("they look up the teams' coaches and Parent Coordinators", async () => {
  const fields = "crew_member_id.person_id.id,crew_member_id.person_id.first_name,position_id.name,race_team_id";
  scene.rows = await read(await theirSession(), "crew_terms", `?fields=${fields}&limit=-1`);
});
Step("they look up the Google Groups", async () => {
  scene.rows = await read(await theirSession(), "google_groups");
});

const shareContact = async (session: DirectusSession, registrationId: string | undefined, value: boolean | null) =>
  (await session.request("PATCH", `/items/clubspot_registrations/${registrationId}`, { share_contact: value })).status;

// Then: what they see.

parameter("someone", ["the teammate", "the teammate's parent", "the sailor", "the sailor's parent", "the parent"]);

const rowOf = (who: Person) => scene.rows.find((row) => row["id"] === who.id);

Step("they see {someone}", (_, label: string) => {
  expect(ids(scene.rows)).toContain(the(label).id);
});
Step("they don't see {someone}", (_, label: string) => {
  expect(ids(scene.rows)).not.toContain(the(label).id);
});
Step("they see their child", async () => {
  expect(ids(await read(await theirSession(), "people"))).toContain(the("the child").id);
});
Step("they see {someone}'s email", (_, label: string) => {
  expect(rowOf(the(label))?.["email"]).toBe(the(label).email);
});
Step("they see {someone}'s name", (_, label: string) => {
  expect(rowOf(the(label))?.["first_name"]).toBeTruthy();
});

Step("they see {someone}'s school", (_, label: string) => {
  expect(rowOf(the(label))?.["school"]).toBe(SCHOOL);
});
Step("they don't see {someone}'s school", (_, label: string) => {
  const row = rowOf(the(label));
  expect(row).toBeDefined();
  expect(row?.["school"] ?? null).toBeNull();
});
Step("they see the team's program area and Google Group", () => {
  expect(scene.rows).toEqual([
    {
      id: programId,
      program_group_id: { race_teams: [{ google_group_id: { email: expect.any(String) } }] },
      product_id: { program_area_id: { name: expect.any(String) } },
    },
  ]);
});
const termOf = (label: string) =>
  scene.rows.find(
    (row) => (row["crew_member_id"] as { person_id?: { id?: string } } | null)?.person_id?.id === the(label).id,
  );
Step("they see the Parent Coordinator's name and position", () => {
  expect(termOf("the Parent Coordinator")).toMatchObject({
    crew_member_id: { person_id: { first_name: expect.any(String) } },
    position_id: { name: PARENT_COORDINATOR },
  });
});
Step("they don't see the one whose term ended", () => {
  expect(termOf("the past Parent Coordinator")).toBeUndefined();
});
Step("they don't see that Google Group", () => {
  expect(ids(scene.rows)).not.toContain(groupId);
});

// Directus returns `email` and `phone` on every row once any policy grants them, and null on a row
// whose own filter doesn't match, so a hidden value and a missing row read the same.
// So each check first finds the row, which their name puts on the roster.
function noContactDetails(...labels: string[]): void {
  for (const label of labels) {
    const row = rowOf(the(label));
    expect(row, label).toBeDefined();
    expect(row?.["first_name"], label).toBeTruthy();
    expect(row?.["email"], label).toBeFalsy();
    expect(row?.["phone"], label).toBeFalsy();
  }
}
Step("they don't see {someone}'s email or phone", (_, label: string) => noContactDetails(label));
Step("they don't see {someone}'s or their parent's email or phone", (_, label: string) =>
  noContactDetails(label, `${label}'s parent`),
);

Step("they see only themselves and their child", () => {
  expect(ids(scene.rows)).toEqual(new Set([the("the parent").id, the("the child").id]));
});
Step("they see no one", () => {
  expect(scene.rows).toEqual([]);
});
Step("they see their child's medical information", () => {
  expect(scene.rows.map((row) => row["person_id"])).toContain(the("the child").id);
});
for (const text of ["not the other sailor's", "not the teammate's"]) {
  Step(text, () => {
    expect(scene.rows.map((row) => row["person_id"])).not.toContain(the("the teammate").id);
  });
}
Step("they see their own medical information", () => {
  expect(scene.rows.map((row) => row["person_id"])).toContain(scene.me!.id);
});

// A link's id and order show too, and say nothing about who's whose.
const link = (subject: Person, guardian: Person) =>
  expect.objectContaining({ subject_id: subject.id, contact_id: guardian.id, relationship_type: "guardian" });
Step("they see themselves listed as their child's parent", () => {
  expect(scene.rows).toContainEqual(link(the("the child"), the("the parent")));
});
Step("they see who {someone}'s parent is", (_, label: string) => {
  const subject = the(label);
  expect(scene.rows).toContainEqual(link(subject, subject.guardian!));
});
Step("they don't see who {someone}'s parent is", (_, label: string) => {
  const subject = the(label);
  expect(scene.rows).not.toContainEqual(link(subject, subject.guardian!));
});

Step("a teammate who hasn't answered the sharing question, and their parent, who has signed in", async () => {
  const teammate = await aTeammate({ share: null });
  const parent = call("the teammate's parent", await guardianOf(teammate));
  parent.user = await createUser(parent.email, "Community");
  await linkLogin(parent.user.userId, parent.id);
});

const lookUp = (filter: object) =>
  `?fields=id,household_id.share_contact&filter=${encodeURIComponent(JSON.stringify(filter))}`;
Step("they look themselves up by their login", async () => {
  scene.rows = await read(await theirSession(), "people", lookUp({ id: { _eq: "$CURRENT_USER.person_id" } }));
});
Step("they see only themselves, with whether their household shares", async () => {
  expect(scene.rows).toEqual([{ id: scene.me!.id, household_id: { share_contact: await shares(scene.me!) } }]);
});
Step("they look the teammate's parent up by their login", async () => {
  const { status } = await (
    await theirSession()
  ).request("GET", `/items/people${lookUp({ logins: { id: { _eq: the("the teammate's parent").user!.userId } } })}`);
  expectRefusal(() => expect(status).toBe(403));
});

/** Changes whether `who`'s household shares its email and phone, as the signed-in user. */
const sharing = async (who: Person, value: boolean) =>
  (await (await theirSession()).request("PATCH", `/items/households/${who.householdId}`, { share_contact: value }))
    .status;
const shares = async (who: Person) =>
  (await (await admin()).ok("GET", `/items/households/${who.householdId}?fields=share_contact`)).share_contact;

Step("they can't change whether their household shares", async () => {
  const sailing = the("the sailor");
  expect(await sharing(sailing, true)).toBe(403);
  expect(await shareContact(await asThe("the sailor"), sailing.registrationId, true)).toBeGreaterThanOrEqual(400);
});
Step("they can stop sharing and share again", async () => {
  for (const value of [false, true]) {
    expect(await sharing(scene.me!, value)).toBeLessThan(300);
    expect(await shares(scene.me!)).toBe(value);
  }
});
Step("they can't change whether the teammate's household shares", async () => {
  const parent = the("the teammate's parent");
  expect(await sharing(parent, true)).toBe(403);
  expect(await shares(parent)).toBeNull();
});
// A household's details.

Step("a parent whose child is signed up for a program, and the child's other parent", async () => {
  await aGuardian("Community");
  const other = call("the other parent", await guardianOf(the("the child")));
  other.phone = phone();
  await (await admin()).ok("PATCH", `/items/people/${other.id}`, { phone: other.phone });
});
Step("they look at their household", async () => {
  const fields = "members.id,members.first_name,members.email,members.phone";
  const [home] = await read(await theirSession(), "households", `?fields=${fields}`);
  scene.rows = (home?.["members"] as Row[] | undefined) ?? [];
});
Step("they see the other parent's email and phone", () => {
  const other = the("the other parent");
  expect(rowOf(other)).toMatchObject({ email: other.email, phone: other.phone });
});

/** Changes `who`'s details as the signed-in user, and returns the status. */
const edit = async (who: Person, details: Row) =>
  (await (await theirSession()).request("PATCH", `/items/people/${who.id}`, details)).status;
const detailsOf = async (who: Person, fields: string[]) =>
  (await (await admin()).ok("GET", `/items/people/${who.id}?fields=${fields.join(",")}`)) as Row;

/** A school on the club's list, which a family picks from. */
const aSchool = async () => (await adminCreate("schools", { id: randomUUID(), name: `School ${key("school")}` })).id;

for (const label of ["child", "parent"]) {
  Step(`they can change their ${label}'s display name, phone, and school from the list`, async () => {
    const who = the(`the ${label}`);
    const details = { display_name: `Skipper ${runId}`, phone: phone(), school_id: await aSchool(), school: null };
    expect(await edit(who, details)).toBeLessThan(300);
    expect(await detailsOf(who, Object.keys(details))).toEqual(details);
  });
}
Step("they can give their child's school in their own words", async () => {
  const child = the("the child");
  const details = { school_id: null, school: SCHOOL };
  expect(await edit(child, details)).toBeLessThan(300);
  expect(await detailsOf(child, Object.keys(details))).toEqual(details);
});
Step("they can change the other parent's phone", async () => {
  const other = the("the other parent");
  const number = phone();
  expect(await edit(other, { phone: number })).toBeLessThan(300);
  expect((await detailsOf(other, ["phone"]))["phone"]).toBe(number);
});
Step("they can't change their own email or their child's", async () => {
  for (const who of [scene.me!, the("the child")]) {
    expect(await edit(who, { email: email("changed") })).toBe(403);
    expect((await detailsOf(who, ["email"]))["email"]).toBe(who.email);
  }
});
// A login with no person once matched everyone with no household, through the household rule's join.
Step("a person in the CRM who isn't in a household", async () => {
  call("that person", await person("stranger", ADULT, { phone: phone() }));
});
Step("they can't change that person's phone", async () => {
  const stranger = the("that person");
  expect(await edit(stranger, { phone: phone() })).toBe(403);
  expect((await detailsOf(stranger, ["phone"]))["phone"]).toBe(stranger.phone);
});
Step("they can't change the teammate's display name", async () => {
  const teammate = the("the teammate");
  expect(await edit(teammate, { display_name: "Changed" })).toBe(403);
  expect((await detailsOf(teammate, ["display_name"]))["display_name"]).toBeNull();
});

// A sailor's program is their entry's class, and Clubspot's camp holds the class.
Step("they can't move their child to another program", async () => {
  const other = await team();
  const session = await asThe("the parent");
  const { registrationId, entryId } = the("the child");
  const moves = [
    await session.request("PATCH", `/items/clubspot_registration_entries/${entryId}`, { class_id: other.classId }),
    await session.request("PATCH", `/items/clubspot_registrations/${registrationId}`, {
      camp_id: (await camp("ended")).id,
    }),
  ];
  for (const { status } of moves) {
    expect(status).toBeGreaterThanOrEqual(400);
  }
});

// They see the teammate's registration, but none of Clubspot's, which hold the answers. The person's
// own answer comes back null, since the fields Directus returns span every read rule on the role.
Step("they can't see the teammate's sharing answer", async () => {
  const teammate = the("the teammate");
  expect(scene.rows).toContainEqual(expect.objectContaining({ person_id: teammate.id }));
  expect(scene.rows.some((row) => "share_contact" in row)).toBe(false);
  const person = await read(await theirSession(), "people", `?filter[id][_eq]=${teammate.id}`);
  expect(person).toHaveLength(1);
  expect(person[0]?.["share_contact"] ?? null).toBeNull();
});
Step("they can't see the teammate's sign-up answers", () => {
  expect(scene.rows.find((row) => row["id"] === the("the teammate").participantId)).toBeUndefined();
});

Step("they can't see anyone's extra emails or phone numbers", async () => {
  const { status, body } = await (await theirSession()).request("GET", "/items/contact_points");
  if (status !== 403) {
    expect(status).toBe(200);
    expect(body.data).toEqual([]);
  }
});

Step("they can't change their child's details", async () => {
  const { status } = await (
    await theirSession()
  ).request("PATCH", `/items/people/${the("the child").id}`, { last_name: "Changed" });
  expect(status).toBe(403);
});
Step("they can't change their child's medical information", async () => {
  const { status } = await (
    await theirSession()
  ).request("PATCH", `/items/medical_profiles/${the("the child").medicalProfileId}`, { medications: "none" });
  expect(status).toBe(403);
});

// Searches on a detail hidden from the viewer (cyc-seattle/isthmia#175). Each pairs the real value
// with one no one has: if the two answers differ, or either finds someone the viewer couldn't
// already see, the search leaks the detail.
const searches: Record<string, () => [string, string, string]> = {
  "the teammate's email": () => ["filter[email][_eq]", the("the teammate").email, email("nobody")],
  "the first letters of the teammate's email": () => [
    "filter[email][_starts_with]",
    the("the teammate").email.split("@")[0]!,
    `nobody.${runId}`,
  ],
  "the teammate's phone": () => ["filter[phone][_eq]", the("the teammate").phone!, "+19999999999"],
  "any part of the teammate's email": () => ["search", the("the teammate").email, email("nobody")],
  "the teammate's parent's email": () => [
    "filter[my_contacts][contact_id][email][_eq]",
    the("the teammate's parent").email,
    email("nobody"),
  ],
};
parameter("search", Object.keys(searches));

Step("they search people for {search}", async (_, search: string) => {
  const session = await theirSession();
  const [query, real, nobody] = searches[search]!();
  scene.baseline = ids(await read(session, "people"));
  scene.probes = [];
  for (const value of [real, nobody]) {
    const result = await session.request("GET", `/items/people?${query}=${encodeURIComponent(value)}`);
    // Refusing the search outright leaks nothing either.
    expect([200, 403], `${query}=${value}`).toContain(result.status);
    scene.probes.push(result.status === 200 ? result.body.data : []);
  }
});
Step("they ask for everyone with a phone number on file", async () => {
  const result = await (await theirSession()).request("GET", "/items/people?filter[phone][_nnull]=true");
  expect([200, 403]).toContain(result.status);
  scene.probes = [result.status === 200 ? result.body.data : []];
});
Step("they don't find the teammate", () => {
  for (const probe of scene.probes) {
    expect(ids(probe)).not.toContain(the("the teammate").id);
  }
  if (scene.probes.length === 2) {
    const [real, nobody] = scene.probes as [Row[], Row[]];
    expect(ids(real)).toEqual(ids(nobody));
    for (const id of ids(real)) {
      expect(scene.baseline).toContain(id);
    }
  }
});

// Reads that reach a person through another collection's relation, or a `deep` filter, where
// Directus applies the related collection's own rules.
const throughRelations = [
  // Only fields some rule grants Team: Directus refuses a whole request that names any other.
  "registrations?fields=id,person_id.id,person_id.first_name,person_id.email,person_id.phone",
  "contacts?fields=subject_id.id,subject_id.email,subject_id.phone,contact_id.id,contact_id.first_name,contact_id.email,contact_id.phone",
  `people?fields=id,my_contacts.contact_id.id,my_contacts.contact_id.email,my_contacts.contact_id.phone&deep=${encodeURIComponent(
    JSON.stringify({ my_contacts: { _filter: { contact_id: { email: { _nnull: true } } } } }),
  )}`,
  "medical_profiles?fields=person_id,allergies",
];

/** Every object anywhere in `value` with an `id`. */
function withIds(value: unknown): Row[] {
  if (Array.isArray(value)) return value.flatMap(withIds);
  if (value === null || typeof value !== "object") return [];
  const row = value as Row;
  return [...("id" in row ? [row] : []), ...Object.values(row).flatMap(withIds)];
}

Step("they look the teammate and their parent up through their sign-ups and parent links", async () => {
  const session = await theirSession();
  scene.rows = [];
  scene.probes = [];
  for (const query of throughRelations) {
    const { status, body } = await session.request("GET", `/items/${query}&limit=-1`);
    // The query guard refuses a `deep` filter on a hidden field, which leaks nothing either.
    expect([200, 403], query).toContain(status);
    const data: Row[] = status === 200 ? body.data : [];
    if (query.startsWith("medical_profiles")) scene.probes.push(data);
    else scene.rows.push(...withIds(data));
  }
});
Step("they see the teammate and their parent by name", () => {
  for (const label of ["the teammate", "the teammate's parent"]) {
    expect(
      scene.rows.some((row) => row["id"] === the(label).id && row["first_name"]),
      label,
    ).toBe(true);
  }
});
Step("they don't see either one's email, phone, or medical information", () => {
  const hidden = new Set([the("the teammate").id, the("the teammate's parent").id]);
  for (const row of scene.rows.filter((row) => hidden.has(row["id"] as string))) {
    expect(row["email"] ?? null, JSON.stringify(row)).toBeNull();
    expect(row["phone"] ?? null, JSON.stringify(row)).toBeNull();
  }
  for (const medical of scene.probes.flat()) {
    expect(hidden.has(medical["person_id"] as string), JSON.stringify(medical)).toBe(false);
  }
});

// Directus sorts, groups, and aggregates on the raw column, so the query guard refuses them outright.
const revealing = ["sort=email", "groupBy[]=email&aggregate[count]=id", "aggregate[countDistinct]=phone"];

Step("they ask for a list that would reveal hidden emails or phone numbers", async () => {
  const session = await theirSession();
  const statuses: Record<string, number> = {};
  for (const query of revealing) {
    statuses[query] = (await session.request("GET", `/items/people?${query}`)).status;
  }
  expectRefusal(() => expect(statuses).toEqual(Object.fromEntries(revealing.map((query) => [query, 403]))));
});

// They see themselves, who aren't in the program.
Step("they see no one in the program", async () => {
  const session = await theirSession();
  for (const collection of [
    "people",
    "contacts",
    "clubspot_registrations",
    "clubspot_registration_entries",
    "clubspot_participants",
    "registrations",
  ]) {
    const rows = await read(session, collection);
    expect(
      rows.filter((row) => row["id"] !== scene.me?.id),
      collection,
    ).toEqual([]);
  }
});

/** The rows `table` has for `ids`, as the roster page reads them. */
async function readByIds(
  session: DirectusSession,
  table: string,
  field: string,
  values: unknown[],
  fields: string[],
  filter: Row = {},
): Promise<Row[]> {
  const params = new URLSearchParams({
    limit: "-1",
    fields: fields.join(","),
    filter: JSON.stringify({ _and: [{ [field]: { _in: values } }, filter] }),
  });
  const { status, body } = await session.request("GET", `/items/${table}?${params.toString()}`);
  scene.statuses.push(status);
  return status === 200 ? body.data : [];
}

/** The fields of `wanted` some rule lets them read, which the page asks for so Directus doesn't refuse the request. */
function readable(permissions: Record<string, { read?: { fields?: string[] } }>, table: string, wanted: string[]) {
  const fields = permissions[table]?.read?.fields ?? [];
  return fields.includes("*") ? wanted : wanted.filter((field) => fields.includes(field));
}

// The roster page's requests (sail-team's src/directus/roster.ts), copied by hand.
Step("they open the roster page", async () => {
  const session = await theirSession();
  scene.statuses = [];
  const me = await session.request("GET", "/permissions/me");
  scene.statuses.push(me.status);
  const permissions = me.body.data ?? {};
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 12);
  const recent = new URLSearchParams({
    limit: "-1",
    fields: "id,product_id,session_id.starts_on,session_id.ends_on",
    filter: JSON.stringify({ session_id: { ends_on: { _gte: since.toISOString().slice(0, 10) } } }),
  });
  const offerings = await session.request("GET", `/items/offerings?${recent.toString()}`);
  scene.statuses.push(offerings.status);
  const offeringRows: Row[] = offerings.status === 200 ? offerings.body.data : [];
  const programs = await readByIds(
    session,
    "programs",
    "product_id",
    [...new Set(offeringRows.map((row) => row["product_id"]))],
    readable(permissions, "programs", ["id", "product_id", "name", "team"]),
  );
  const registrations = await readByIds(
    session,
    "registrations",
    "offering_id",
    offeringRows.map((row) => row["id"]),
    ["person_id", "offering_id", "status"],
    { status: { _eq: "confirmed" } },
  );
  const sailors = [...new Set(registrations.map((row) => row["person_id"]))];
  const contacts = await readByIds(
    session,
    "contacts",
    "subject_id",
    sailors,
    ["subject_id", "contact_id", "relationship_type"],
    { relationship_type: { _eq: "guardian" } },
  );
  const people = await readByIds(
    session,
    "people",
    "id",
    [...new Set([...sailors, ...contacts.map((row) => row["contact_id"])])],
    readable(permissions, "people", ["id", "first_name", "last_name", "email", "phone"]),
  );
  scene.roster = { programs, people };
});
Step("the page loads without errors and shows the teams' rosters", () => {
  expect(
    scene.statuses.every((status) => status === 200),
    JSON.stringify(scene.statuses),
  ).toBe(true);
  expect(ids(scene.roster.programs)).toContain(scene.team!.programId);
  for (const label of ["the child", "the parent"]) {
    expect(ids(scene.roster.people), label).toContain(the(label).id);
  }
});
