import { randomUUID } from "node:crypto";
import { afterAll, expect } from "vitest";
import { WEBSITE_FOLDER } from "../../stacks/backend/migrations/cyc0007-website-folder.cjs";
import { WEBSITE_CALENDAR_READS, WEBSITE_CATALOG_READS } from "../../stacks/backend/policies.ts";
import { describeAccessFeature, onEachScenario, Step, theirSession } from "./steps/index.ts";
import { admin, adminCreate, newRow, row, runId, runRows } from "./steps/rows.ts";
import { newCamp, newProgram, signUp } from "./steps/teams.ts";

// A 1x1 transparent PNG.
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const uploaded: string[] = [];
let pageId: string | undefined;
let pictureId: string | undefined;
let programGroupId: string | undefined;
let refused: { status: number; body: unknown } | undefined;
onEachScenario(() => {
  pageId = undefined;
  pictureId = undefined;
  programGroupId = undefined;
  refused = undefined;
});

// Files aren't items, so the shared cleanup can't delete them.
afterAll(async () => {
  for (const id of uploaded) {
    await (await admin()).request("DELETE", `/files/${id}`);
  }
});

async function upload(folder: string | null): Promise<string> {
  const form = new FormData();
  if (folder !== null) {
    form.append("folder", folder);
  }
  form.append("title", `Picture ${runId}`);
  form.append("file", new Blob([PICTURE], { type: "image/png" }), `picture-${runId}.png`);
  const file = await (await admin()).upload(form);
  uploaded.push(file.id);
  return file.id;
}

Step("a page on the website", async () => {
  const slug = `page-${runId}-${randomUUID().slice(0, 8)}`;
  pageId = (await adminCreate("website_pages", { id: randomUUID(), slug, title: `Page ${runId}` })).id;
});
Step("it can see the page", async () => {
  const { status, body } = await (await theirSession()).request("GET", `/items/website_pages/${pageId}`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data.id).toBe(pageId);
});

Step("a picture in the website's folder", async () => {
  pictureId = await upload(WEBSITE_FOLDER);
});
Step("a picture outside the website's folder", async () => {
  pictureId = await upload(null);
});

// Both the file's details and the picture itself.
Step("it can see the picture", async () => {
  const user = await theirSession();
  const { status, body } = await user.request("GET", `/files/${pictureId}`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(await user.fetchAsset(pictureId!)).toBe(200);
});
Step("it can't see the picture", async () => {
  const user = await theirSession();
  const { status, body } = await user.request("GET", `/files/${pictureId}`);
  expect(status, JSON.stringify(body)).toBe(403);
  expect(await user.fetchAsset(pictureId!)).toBe(403);
});

// Every collection, the system's own included, read through its own route. A route Directus doesn't
// serve, such as its migrations', is skipped.
Step(
  "it can't see anything outside the website, crew's public profiles, what's on sale, and the calendars",
  async () => {
    const everything: { collection: string; schema: unknown }[] = await (
      await admin()
    ).ok("GET", "/collections?limit=-1");
    const allowed = new Set([
      "directus_files",
      "directus_folders",
      "crew_members",
      "crew_terms",
      "crew_positions",
      "people",
      "programs",
      "program_groups",
      "race_teams",
      "offerings",
      "sessions",
      "offering_schedule",
      "activities",
      "clubspot_camps",
      "clubspot_classes",
      ...WEBSITE_CALENDAR_READS.map(({ collection }) => collection),
    ]);
    const seen: string[] = [];
    for (const { collection, schema } of everything) {
      // A folder in the Data Studio has no table.
      if (schema === null || collection.startsWith("website_") || allowed.has(collection)) {
        continue;
      }
      const route = collection.startsWith("directus_")
        ? `/${collection.slice("directus_".length)}?limit=1`
        : `/items/${collection}?limit=1`;
      if ((await (await admin()).request("GET", route)).status === 404) {
        continue;
      }
      const { status } = await (await theirSession()).request("GET", route);
      seen.push(`${collection}: ${status}`);
    }
    expect(seen.filter((line) => !line.endsWith(": 403"))).toEqual([]);
    expect(seen.length).toBeGreaterThan(50);
  },
);

Step("a program with a page, in a group", async () => {
  await runRows();
  const group = await adminCreate("program_groups", { id: randomUUID(), name: `Group ${runId}`, kind: "group" });
  programGroupId = group.id;
  await (
    await admin()
  ).ok("PATCH", `/items/programs/${row["programs"]}`, {
    program_group_id: programGroupId,
    website_slug: `program-${runId}-${randomUUID().slice(0, 8)}`,
  });
});
Step("it looks at the program through its group", async () => {
  const fields = encodeURIComponent("id,programs.*");
  refused = await (await theirSession()).request("GET", `/items/program_groups/${programGroupId}?fields=${fields}`);
});

// Directus leaves out the fields a user can't read, so a program has only the ones the website reads.
Step("it sees only the program's name, ages, group and page", () => {
  expect(refused, "nothing was asked").toBeDefined();
  const { status, body } = refused!;
  expect(status, JSON.stringify(body)).toBe(200);
  const programs = (body as { data: { programs: Record<string, unknown>[] } }).data.programs;
  expect(programs.length, "the group lists its program").toBeGreaterThan(0);
  const reads = WEBSITE_CATALOG_READS.find(({ collection }) => collection === "programs")!.fields;
  for (const program of programs) {
    expect(Object.keys(program).sort(), JSON.stringify(body)).toEqual([...reads].sort());
  }
});

const adminPatch = async (collection: string, id: string, changes: Record<string, unknown>) =>
  (await admin()).ok("PATCH", `/items/${collection}/${id}`, changes);

let sale: { programId: string; offeringId: string; campId: string; scheduleId: string; dayId: string } | undefined;
onEachScenario(() => {
  sale = undefined;
});

/** Takes the offering's session out of Clubspot, and so out of its camp, as one planned before its camp exists. */
async function outOfCamp(offeringId: string): Promise<void> {
  const { session_id: sessionId } = await (await admin()).ok("GET", `/items/offerings/${offeringId}?fields=session_id`);
  await adminPatch("sessions", sessionId, { clubspot_session_id: null, clubspot_camp_id: null });
}

/**
 * An offering of a new program, in its Clubspot camp, with a sailor confirmed in it. It meets on Tuesdays, and on
 * one day next week. Its session can be in no camp, or the camp archived, and the offering or the day archived, or
 * the program.
 */
async function onSale(
  campIsPublic: boolean,
  { archived = false, camp: campState = "open", dayCancelled = false, programArchived = false }: OnSale = {},
): Promise<void> {
  const program = await newProgram(await newCamp("running"));
  if (programArchived) await adminPatch("programs", program.programId, { archived_at: new Date().toISOString() });
  await adminPatch("clubspot_camps", program.camp.id, {
    public: campIsPublic,
    registration_closed: false,
    archived: campState === "archived",
  });
  await adminPatch("offerings", program.offeringId, {
    price_cents: 67_500,
    capacity: 12,
    ...(archived && { archived_at: new Date().toISOString() }),
  });
  const person = await adminCreate("people", await newRow("people"));
  await signUp(person.id, program);
  await adminPatch("offerings", program.offeringId, { confirmed_count: 1 });
  const schedule = await adminCreate("offering_schedule", {
    id: randomUUID(),
    offering_id: program.offeringId,
    weekday: 2,
    start_time: "16:15:00",
    end_time: "19:30:00",
  });
  const day = await adminCreate("activities", {
    id: randomUUID(),
    offering_id: program.offeringId,
    date: daysAgo(-7),
    start_time: "16:15:00",
    end_time: "19:30:00",
    ...(dayCancelled && { archived_at: new Date().toISOString() }),
  });
  if (campState === "none") await outOfCamp(program.offeringId);
  sale = {
    programId: program.programId,
    offeringId: program.offeringId,
    campId: program.camp.id,
    scheduleId: schedule.id,
    dayId: day.id,
  };
}
interface OnSale {
  archived?: boolean;
  camp?: "open" | "none" | "archived";
  dayCancelled?: boolean;
  programArchived?: boolean;
}
Step("an offering in a public Clubspot camp, with a sailor confirmed in it", () => onSale(true));
Step("an offering in a public Clubspot camp, which meets on Tuesdays from 4:15 to 7:30 pm", () => onSale(true));
Step("an offering in a public Clubspot camp, with one of its days cancelled", () =>
  onSale(true, { dayCancelled: true }),
);
Step("an archived offering", () => onSale(true, { archived: true }));
Step("an offering in a public Clubspot camp, of a program that stopped running", () =>
  onSale(true, { programArchived: true }),
);
Step("an offering in a Clubspot camp that isn't public", () => onSale(false));
Step("an offering in no Clubspot camp, which meets on Tuesdays from 4:15 to 7:30 pm", () =>
  onSale(true, { camp: "none" }),
);
Step(
  "an offering in no Clubspot camp, of a program with a page, which meets on Tuesdays from 4:15 to 7:30 pm",
  async () => {
    await onSale(true, { camp: "none" });
    await adminPatch("programs", sale!.programId, { website_slug: `program-${runId}-${randomUUID().slice(0, 8)}` });
  },
);
Step(
  "an offering in no Clubspot camp, of a program in a group in a race team with a page, which meets on Tuesdays from 4:15 to 7:30 pm",
  async () => {
    await onSale(true, { camp: "none" });
    const team = await adminCreate("program_groups", {
      id: randomUUID(),
      name: `Team ${runId}`,
      kind: "group",
      website_slug: `team-${runId}-${randomUUID().slice(0, 8)}`,
    });
    const pod = await adminCreate("program_groups", {
      id: randomUUID(),
      name: `Pod ${runId}`,
      kind: "group",
      parent_id: team.id,
    });
    await adminPatch("programs", sale!.programId, { program_group_id: pod.id });
  },
);
Step("an offering in an archived Clubspot camp, which meets on Tuesdays from 4:15 to 7:30 pm", () =>
  onSale(true, { camp: "archived" }),
);

Step("it can see the offering's schedule", async () => {
  const { status, body } = await read(
    byId("offering_schedule", sale!.scheduleId, "offering_id,weekday,start_time,end_time"),
  );
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toEqual([
    { offering_id: sale!.offeringId, weekday: 2, start_time: "16:15:00", end_time: "19:30:00" },
  ]);
});
Step("it can see the days the offering meets", async () => {
  const { status, body } = await read(byId("activities", sale!.dayId, "id,offering_id,date,start_time,end_time"));
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toEqual([
    {
      id: sale!.dayId,
      offering_id: sale!.offeringId,
      date: daysAgo(-7),
      start_time: "16:15:00",
      end_time: "19:30:00",
    },
  ]);
});
Step("it can't see the cancelled day", () => seesNothing(byId("activities", sale!.dayId)));
Step("it can't see the program", () => seesNothing(byId("programs", sale!.programId)));
Step("it can't see the offering, its schedule, or the days it meets", async () => {
  await seesNothing(byId("offerings", sale!.offeringId));
  await seesNothing(byId("offering_schedule", sale!.scheduleId));
  await seesNothing(byId("activities", sale!.dayId));
});

Step("it can see the offering's dates, price and capacity, and that one is confirmed", async () => {
  const fields = "session_id.name,session_id.starts_on,session_id.ends_on,price_cents,capacity,confirmed_count";
  const { status, body } = await read(`/items/offerings/${sale!.offeringId}?fields=${fields}`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toMatchObject({ price_cents: 67_500, capacity: 12, confirmed_count: 1 });
  expect(body.data.session_id).toMatchObject({ starts_on: expect.any(String), ends_on: expect.any(String) });
});
const campOf = async () => {
  const camp = "session_id.clubspot_camp_id";
  const fields = ["id", "name", "public", "registration_closed"].map((f) => `${camp}.${f}`).join(",");
  const { status, body } = await read(`/items/offerings/${sale!.offeringId}?fields=${fields}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body.data.session_id.clubspot_camp_id;
};
Step("it can see the offering's camp, and whether it takes registrations", async () => {
  expect(await campOf()).toEqual({
    id: sale!.campId,
    name: expect.any(String),
    public: true,
    registration_closed: false,
  });
});
Step("it can see the offering's camp, and that it isn't public", async () => {
  expect(await campOf()).toMatchObject({ id: sale!.campId, name: expect.any(String), public: false });
});
Step("it can see when the offering's class takes registrations", async () => {
  const fields = ["registration_open", "registration_opens_at", "registration_closes_at"]
    .map((f) => `clubspot_class_id.${f}`)
    .join(",");
  const { status, body } = await read(`/items/offerings/${sale!.offeringId}?fields=${fields}`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data.clubspot_class_id).toEqual({
    registration_open: false,
    registration_opens_at: null,
    registration_closes_at: null,
  });
  // Not the class's program, its camp's link, or its registrations.
  for (const field of ["program_id", "camp_id", "registration_entries"]) {
    const answer = await read(`/items/offerings/${sale!.offeringId}?fields=clubspot_class_id.${field}`);
    if (answer.status !== 403) expect(answer.body.data.clubspot_class_id, field).not.toHaveProperty(field);
  }
});
Step("it can't see who registered, or its session's link to Clubspot", async () => {
  {
    const { status } = await read(`/items/offerings/${sale!.offeringId}?fields=session_id.clubspot_session_id`);
    expect(status).toBe(403);
  }
  // Directus 12 leaves out a relation it may not read, rather than refusing: the answer is just the offering's key.
  for (const fields of ["registrations.person_id", "registrations.*"]) {
    const { status, body } = await read(`/items/offerings/${sale!.offeringId}?fields=${fields}`);
    if (status !== 403) {
      expect(status, fields).toBe(200);
      expect(body.data, fields).toBe(sale!.offeringId);
    }
  }
  const filter = encodeURIComponent(JSON.stringify({ registrations: { person_id: { _nnull: true } } }));
  expect((await read(`/items/offerings?fields=id&filter=${filter}`)).status).toBe(403);
  const { status } = await read(`/items/registrations?limit=1`);
  expect(status).toBe(403);
});
Step("it can't see the offering", () => seesNothing(byId("offerings", sale!.offeringId)));
Step("it can't see the camp", () => seesNothing(byId("clubspot_camps", sale!.campId)));

Step("a sponsor whose logo is kept outside the website's folder", async () => {
  pictureId = await upload(null);
  await adminCreate("website_sponsors", { id: randomUUID(), name: `Sponsor ${runId}`, logo: pictureId });
});
Step("it searches the sponsors by their logo's file name", async () => {
  const filter = encodeURIComponent(JSON.stringify({ logo: { filename_download: { _nnull: true } } }));
  refused = await (await theirSession()).request("GET", `/items/website_sponsors?filter=${filter}`);
});

// Crew. Each crew member has a person of their own, and a term in a position of their own.
let crew: { memberId: string; termId: string; qualificationId: string; personId: string } | undefined;
onEachScenario(() => {
  crew = undefined;
});
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

let groupListing: string | undefined;
onEachScenario(() => {
  groupListing = undefined;
});

/** A crew member with a term, on an Our Crew list, a group's page, or neither. */
async function aCrewMember(on: "list" | "group" | "nowhere", position: string, ends_on: string | null): Promise<void> {
  await runRows();
  const member = await adminCreate("crew_members", await newRow("crew_members"));
  if (on === "list") {
    await adminCreate("website_crew", await newRow("website_crew", { crew_member_id: member.id }));
  } else if (on === "group") {
    const group = await adminCreate("program_groups", await newRow("program_groups"));
    const fixed = { crew_member_id: member.id, section_id: null, program_group_id: group.id };
    groupListing = (await adminCreate("website_crew", await newRow("website_crew", fixed))).id;
  }
  const positionId = (await adminCreate("crew_positions", { id: randomUUID(), name: `${position} ${runId}` })).id;
  const term = await adminCreate(
    "crew_terms",
    await newRow("crew_terms", { crew_member_id: member.id, position_id: positionId, starts_on: daysAgo(60), ends_on }),
  );
  const held = await adminCreate(
    "crew_qualifications",
    await newRow("crew_qualifications", { crew_member_id: member.id }),
  );
  crew = { memberId: member.id, termId: term.id, qualificationId: held.id, personId: member["person_id"] as string };
}
Step("a crew member on the website, with a current term as Head Coach", () => aCrewMember("list", "Head Coach", null));
Step("a crew member on a program group's page, with a current term as Head Coach", () =>
  aCrewMember("group", "Head Coach", null),
);
Step("a crew member who isn't on the website, with a current term as Head Coach", () =>
  aCrewMember("nowhere", "Head Coach", null),
);
Step("a crew member on the website whose term as Treasurer ended yesterday", () =>
  aCrewMember("list", "Treasurer", daysAgo(1)),
);

const read = async (path: string) => (await theirSession()).request("GET", path);
const byId = (collection: string, id: string, fields = "id") =>
  `/items/${collection}?fields=${fields}&filter=${encodeURIComponent(JSON.stringify({ id: { _eq: id } }))}`;

Step("it can see their first and last name, whether to show both, and their bio and photo", async () => {
  const fields = "id,show_full_name,website_bio,website_photo,person_id.first_name,person_id.last_name";
  const { status, body } = await read(`/items/crew_members/${crew!.memberId}?fields=${fields}`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data.person_id).toEqual({ first_name: "Casey", last_name: expect.any(String) });
  expect(body.data.show_full_name).toBe(false);
});
Step("it can see their term as Head Coach", async () => {
  const { status, body } = await read(`/items/crew_terms/${crew!.termId}?fields=id,position_id.name`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data.position_id.name).toBe(`Head Coach ${runId}`);
});
// The person's id comes with their crew member, but nothing about them but their name.
Step("it can't see anything else about them in the CRM", async () => {
  const { body } = await read(`/items/crew_members/${crew!.memberId}?fields=person_id`);
  for (const field of ["email", "phone", "date_of_birth", "street", "household_id"]) {
    const { status } = await read(`/items/people/${body.data.person_id}?fields=${field}`);
    expect(status, field).toBe(403);
  }
});
Step("it can't see their name", async () => {
  const filter = encodeURIComponent(JSON.stringify({ id: { _eq: crew!.personId } }));
  const { status, body } = await read(`/items/people?fields=id,first_name,last_name&filter=${filter}`);
  if (status !== 403) {
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.data).toEqual([]);
  }
});
Step("a person in the CRM who isn't on Crew", async () => {
  await runRows();
  const person = await adminCreate("people", await newRow("people", { first_name: "Robin" }));
  crew = { memberId: "", termId: "", qualificationId: "", personId: person.id };
});
Step("it can't see their qualifications or pay", async () => {
  const held = await read(`/items/crew_qualifications/${crew!.qualificationId}`);
  expect(held.status, JSON.stringify(held.body)).toBe(403);
  const pay = await read(`/items/crew_terms/${crew!.termId}?fields=hourly_rate_cents`);
  expect(pay.status, JSON.stringify(pay.body)).toBe(403);
});
// A row its rule hides reads as nothing, not a refusal.
async function seesNothing(path: string): Promise<void> {
  const { status, body } = await read(path);
  if (status !== 403) {
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.data, path).toEqual([]);
  }
}
Step("it can't see them or their terms", async () => {
  await seesNothing(byId("crew_members", crew!.memberId));
  await seesNothing(byId("crew_terms", crew!.termId));
});
Step("it can't see that term", () => seesNothing(byId("crew_terms", crew!.termId)));

Step("it can see that they're on the group's page", async () => {
  const { status, body } = await read(byId("website_crew", groupListing!, "id,program_group_id,crew_member_id"));
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toEqual([
    { id: groupListing, program_group_id: expect.any(String), crew_member_id: crew!.memberId },
  ]);
});
Step("it searches crew members by their person's email", async () => {
  const filter = encodeURIComponent(JSON.stringify({ person_id: { email: { _nnull: true } } }));
  refused = await read(`/items/crew_members?filter=${filter}`);
});

Step("it isn't allowed", () => {
  expect(refused, "nothing was asked").toBeDefined();
  expect(refused!.status, JSON.stringify(refused!.body)).toBe(403);
});

let shownCalendar: { calendarId: string; eventId: string } | undefined;
let days: { next: string; last: string } | undefined;
onEachScenario(() => {
  shownCalendar = undefined;
  days = undefined;
});

/** A calendar with a regatta on it, from a feed, at the run's venue and for its boat class. */
async function aCalendar(fixed: Record<string, unknown>): Promise<void> {
  await runRows();
  const calendar = await adminCreate("calendars", await newRow("calendars", fixed));
  const event = await adminCreate(
    "events",
    await newRow("events", { calendar_id: calendar.id, feed_uid: `regatta-${runId}@example.test` }),
  );
  await adminCreate("event_boat_classes", await newRow("event_boat_classes", { event_id: event.id }));
  shownCalendar = { calendarId: calendar.id, eventId: event.id };
}
Step("a calendar on the website, with a regatta on it at a venue, for a boat class", () =>
  aCalendar({ on_website: true }),
);
Step("a calendar that isn't on the website, with a regatta on it", () => aCalendar({ on_website: false }));
Step("an archived calendar that was on the website, with a regatta on it", () =>
  aCalendar({ on_website: true, archived_at: new Date().toISOString() }),
);
Step("it can see the calendar and the regatta, with its venue and boat class", async () => {
  const fields = "id,name,calendar_id.name,venue_id.name,boat_classes.boat_class_id.name";
  const { status, body } = await read(`/items/events/${shownCalendar!.eventId}?fields=${fields}`);
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toMatchObject({
    id: shownCalendar!.eventId,
    calendar_id: { name: expect.any(String) },
    venue_id: { name: expect.any(String) },
    boat_classes: [{ boat_class_id: { name: expect.any(String) } }],
  });
});
Step("it can't see where the regatta came from in the calendar's feed", async () => {
  const { status } = await read(`/items/events/${shownCalendar!.eventId}?fields=feed_uid`);
  expect(status).toBe(403);
});
Step("it can't see the calendar or the regatta", async () => {
  await seesNothing(byId("calendars", shownCalendar!.calendarId));
  await seesNothing(byId("events", shownCalendar!.eventId));
});

Step("an offering in no Clubspot camp, of a program with a page, which met last week and meets next week", async () => {
  const program = await newProgram(await newCamp("running"));
  await outOfCamp(program.offeringId);
  await adminPatch("programs", program.programId, { website_slug: `program-${runId}-${randomUUID().slice(0, 8)}` });
  const day = async (date: string) =>
    (
      await adminCreate("activities", {
        id: randomUUID(),
        offering_id: program.offeringId,
        date,
        start_time: "16:15:00",
        end_time: "19:30:00",
      })
    ).id;
  days = { next: await day(daysAgo(-7)), last: await day(daysAgo(7)) };
});
Step("it can see the day it meets next week", async () => {
  const { status, body } = await read(byId("activities", days!.next, "id,date,offering_id.product_id"));
  expect(status, JSON.stringify(body)).toBe(200);
  expect(body.data).toEqual([{ id: days!.next, date: daysAgo(-7), offering_id: { product_id: expect.any(String) } }]);
});
Step("it can't see the day it met last week", () => seesNothing(byId("activities", days!.last)));

describeAccessFeature("website.feature");
