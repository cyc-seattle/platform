import { randomUUID } from "node:crypto";
import { admin, adminCreate, type Item, key, newRow, runId } from "./rows.ts";

// Programs, and sailors signed up for them, as Clubspot's mirrors, the catalog's offerings, and the CRM's
// registrations hold them. Each offering is linked to its class as staff would link it, and each
// registration is the one clubspot-sync would make from the mirrors, so a sync run during the tests
// leaves them be.

const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** When a camp ran, as days from today: running now, ended a month ago, or ended 13 months ago. */
export const SEASONS = {
  running: [-7, 7],
  ended: [-60, -30],
  lapsed: [-430, -400],
} as const;
export type Season = keyof typeof SEASONS;

export interface Camp {
  id: string;
  sessionId: string;
  startsOn: string;
  endsOn: string;
}

export interface Program {
  camp: Camp;
  programId: string;
  classId: string;
  offeringId: string;
}

/** A new race team's program group. */
async function raceTeamGroup(): Promise<string> {
  const { program_group_id } = await adminCreate("race_teams", await newRow("race_teams"));
  return program_group_id as string;
}

export async function newCamp(season: Season): Promise<Camp> {
  const [start, end] = SEASONS[season];
  const startsOn = daysFromNow(start);
  const endsOn = daysFromNow(end);
  const { id } = await adminCreate("clubspot_camps", {
    id: key("camp"),
    name: `Camp ${runId}`,
    start_date: startsOn,
    end_date: endsOn,
  });
  const session = await adminCreate("clubspot_sessions", {
    id: key("session"),
    camp_id: id,
    start_date: startsOn,
    end_date: endsOn,
  });
  return { id, sessionId: session.id, startsOn, endsOn };
}

/** A program's class in `camp`, and its offering. A team's program is in a race team's group. */
export async function newProgram(camp: Camp, { team = false, programId }: { team?: boolean; programId?: string } = {}) {
  const { id: program, product_id: productId } = programId
    ? await (await admin()).ok("GET", `/items/programs/${programId}?fields=id,product_id`)
    : await adminCreate(
        "programs",
        await newRow("programs", {
          name: `Program ${key("program")}`,
          program_group_id: team ? await raceTeamGroup() : null,
        }),
      );
  const { id: classId } = await adminCreate("clubspot_classes", {
    id: key("class"),
    name: `Class ${runId}`,
    camp_id: camp.id,
    program_id: program,
  });
  // An offering is the class in one session (cyc-seattle/platform#395): here, the camp's only one.
  await adminCreate("clubspot_session_classes", {
    id: `${camp.sessionId}:${classId}`,
    session_id: camp.sessionId,
    class_id: classId,
  });
  // Its catalog session is the camp's Clubspot session, which the camp's programs share (cyc-seattle/platform#430).
  const filter = encodeURIComponent(JSON.stringify({ clubspot_session_id: { _eq: camp.sessionId } }));
  const [found]: Item[] = await (await admin()).ok("GET", `/items/sessions?fields=id&filter=${filter}`);
  const session =
    found ??
    (await adminCreate("sessions", {
      name: `Session ${runId}`,
      starts_on: camp.startsOn,
      ends_on: camp.endsOn,
      clubspot_session_id: camp.sessionId,
    }));
  const offering = await adminCreate("offerings", {
    id: randomUUID(),
    product_id: productId,
    capacity: null,
    clubspot_class_id: classId,
    session_id: session.id,
  });
  return { camp, programId: program, classId, offeringId: offering.id } satisfies Program;
}

export interface SignUp {
  registrationId: string;
  entryId: string;
  participantId: string;
}

/** Confirms `personId` in `on`, with their answer to Clubspot's sharing question. */
export async function signUp(personId: string, on: Program, share: boolean | null = null): Promise<SignUp> {
  const participant = await adminCreate("clubspot_participants", { id: key("participant"), person_id: personId });
  const registration = await adminCreate("clubspot_registrations", {
    id: key("registration"),
    camp_id: on.camp.id,
    registered_at: new Date().toISOString(),
    status: "confirmed",
    participant_id: participant.id,
    share_contact: share,
  });
  const entry = await adminCreate("clubspot_registration_entries", {
    id: key("entry"),
    registration_id: registration.id,
    session_id: on.camp.sessionId,
    class_id: on.classId,
    status: "confirmed",
  });
  await adminCreate("registrations", {
    id: randomUUID(),
    person_id: personId,
    offering_id: on.offeringId,
    status: "confirmed",
    clubspot_entry_id: entry.id,
  });
  return { registrationId: registration.id, entryId: entry.id, participantId: participant.id };
}

/** Signs `personId` up for a team of their own, in `season`. */
export async function onATeam(personId: string, season: Season = "running"): Promise<void> {
  await signUp(personId, await newProgram(await newCamp(season), { team: true }));
}
