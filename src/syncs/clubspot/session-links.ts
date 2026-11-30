import { randomUUID } from "node:crypto";
import { type DirectusClient } from "../runtime/index.ts";
import { type ClubspotSyncAuditFinding } from "./audit.ts";
import { optionName, shortDates } from "./catalog-names.ts";
import { type NamingClubspotSession, nameSessions } from "./session-names.ts";

/**
 * Puts each offering staff linked to Clubspot the old way, by its own class and session, in its catalog session
 * (cyc-seattle/platform#430, #442). The `cyc_offering_session` trigger links one whose catalog session exists when
 * the link is made; this pass makes the sessions that don't exist yet, named by the maintainer's rules, so the
 * offering's sign-ups import. It runs before the registrations pass, which reads offerings through their session.
 */

export interface LinkOffering {
  id: string;
  product_id: string;
  name: string | null;
  starts_on: string | null;
  ends_on: string | null;
  clubspot_class_id: string | null;
  clubspot_session_id: string | null;
  session_id: string | null;
}

export interface CatalogSession {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
  registration_form_id: string | null;
  clubspot_session_id: string | null;
}

export interface SessionLinkInput {
  clubspotSessions: readonly NamingClubspotSession[];
  camps: readonly { id: string; name: string; start_date: string | null; end_date: string | null }[];
  offerings: readonly LinkOffering[];
  sessions: readonly CatalogSession[];
  forms: readonly { id: string; clubspot_camp_id: string | null }[];
  products: readonly { id: string; name: string }[];
  programs: readonly { product_id: string; program_group_id: string | null }[];
  raceTeamGroups: readonly string[];
}

export interface SessionLinkPlan {
  toCreate: CatalogSession[];
  /** Each offering to put in a session, and the session. */
  links: { offeringId: string; sessionId: string }[];
  findings: ClubspotSyncAuditFinding[];
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}/;
const day = (date: string | null | undefined) => (date && DATE_PATTERN.test(date) ? date.slice(0, 10) : null);

/**
 * The sessions to make and the offerings to link. A new session is dated by its offerings, else Clubspot's session,
 * else its camp, and goes on its camp's form; one with no dates anywhere gets an `offering_without_session` finding.
 * An offering moved to another Clubspot session moves with it. It never renames a session that exists: a new one
 * whose name another on its form already has, for a program they share, takes its choice, else its dates. Every Clubspot-linked
 * session the rules can't name cleanly, still under the name the sync gives it, gets a `session_to_name` finding until staff
 * rename it.
 */
export function planSessionLinks(input: SessionLinkInput, newId: () => string = randomUUID): SessionLinkPlan {
  const clubspotById = new Map(input.clubspotSessions.map((c) => [c.id, c]));
  const campById = new Map(input.camps.map((c) => [c.id, c]));
  const formOfCamp = new Map(
    input.forms.filter((f) => f.clubspot_camp_id !== null).map((f) => [f.clubspot_camp_id!, f.id]),
  );
  const sessionByClubspot = new Map(
    input.sessions.filter((s) => s.clubspot_session_id !== null).map((s) => [s.clubspot_session_id!, s]),
  );

  const sessionById = new Map(input.sessions.map((s) => [s.id, s]));

  const toCreate: CatalogSession[] = [];
  const links: SessionLinkPlan["links"] = [];
  const undated: ClubspotSyncAuditFinding[] = [];
  const made = new Map<string, CatalogSession>();
  const sessionOf = new Map<string, string>();
  for (const offering of input.offerings) {
    if (offering.clubspot_class_id === null || offering.clubspot_session_id === null) continue;
    const clubspotId = offering.clubspot_session_id;
    // One moved to another Clubspot session follows it into that session's catalog session.
    const current = offering.session_id === null ? undefined : sessionById.get(offering.session_id);
    if (current?.clubspot_session_id === clubspotId) continue;
    const existing = sessionByClubspot.get(clubspotId);
    if (existing !== undefined) {
      sessionOf.set(offering.id, existing.id);
      links.push({ offeringId: offering.id, sessionId: existing.id });
      continue;
    }
    let session = made.get(clubspotId);
    if (session === undefined) {
      const clubspot = clubspotById.get(clubspotId);
      const camp = clubspot === undefined ? undefined : campById.get(clubspot.camp_id);
      const startsOn = day(offering.starts_on) ?? day(clubspot?.start_date) ?? day(camp?.start_date);
      if (startsOn === null) {
        undated.push({
          source: "clubspot-sync",
          kind: "offering_without_session",
          subject: offering.id,
          detail: `Offering ${offering.id}: neither it, its Clubspot session nor its camp has dates, so it has no catalog session and its sign-ups wait. Give it dates.`,
        });
        continue;
      }
      const endsOn = day(offering.ends_on) ?? day(clubspot?.end_date) ?? day(camp?.end_date) ?? startsOn;
      session = {
        id: newId(),
        name: clubspot?.name ?? offering.name ?? "",
        starts_on: startsOn,
        ends_on: endsOn < startsOn ? startsOn : endsOn,
        registration_form_id: (camp && formOfCamp.get(camp.id)) ?? null,
        clubspot_session_id: clubspotId,
      };
      made.set(clubspotId, session);
      toCreate.push(session);
    }
    sessionOf.set(offering.id, session.id);
    links.push({ offeringId: offering.id, sessionId: session.id });
  }

  // The rules name every Clubspot-linked session, the existing ones only to see which they leave to decide.
  const linked = input.sessions.filter((s) => s.clubspot_session_id !== null);
  const linkedIds = new Set(linked.map((s) => s.id));
  for (const offering of input.offerings)
    if (!sessionOf.has(offering.id) && offering.session_id !== null && linkedIds.has(offering.session_id))
      sessionOf.set(offering.id, offering.session_id);
  const named = [...linked.map((s) => ({ ...s })), ...toCreate];
  const { sourceOf, toDecide } = nameSessions(
    {
      sessions: [...input.clubspotSessions],
      offerings: [...input.offerings],
      camps: [...input.camps],
      programs: [...input.programs],
      raceTeamGroups: [...input.raceTeamGroups],
    },
    named,
    sessionOf,
    clubspotById,
    new Map(input.products.map((p) => [p.id, p])),
  );

  const productsIn = new Map<string, Set<string>>();
  for (const offering of input.offerings) {
    const id = sessionOf.get(offering.id) ?? offering.session_id;
    if (id === null || id === undefined) continue;
    productsIn.set(id, (productsIn.get(id) ?? new Set()).add(offering.product_id));
  }
  const clashes = (a: CatalogSession, name: string) =>
    input.sessions.some(
      (b) =>
        b.id !== a.id &&
        b.registration_form_id !== null &&
        b.registration_form_id === a.registration_form_id &&
        b.name.toLowerCase() === name.toLowerCase() &&
        [...(productsIn.get(a.id) ?? [])].some((p) => productsIn.get(b.id)?.has(p)),
    );
  // The name the sync gives each, existing ones too, so a finding compares a session with the name it was given.
  for (const session of named) {
    if (!clashes(session, session.name)) continue;
    const option = optionName(sourceOf.get(session.id) ?? "");
    session.name =
      option !== undefined && option !== session.name && !clashes(session, option)
        ? option
        : `${session.name}, ${shortDates(session.starts_on, session.ends_on)}`;
  }

  const stored = new Map(input.sessions.map((s) => [s.id, s.name]));
  const findings: ClubspotSyncAuditFinding[] = [
    ...undated,
    ...toDecide
      .filter(({ session }) => (stored.get(session.id) ?? session.name) === session.name)
      .map(({ session, tried }) => ({
        source: "clubspot-sync",
        kind: "session_to_name" as const,
        subject: session.id,
        detail: `Session "${session.name}" (${session.id}): the naming rules can't name it cleanly, so rename it. They tried: ${tried.join("; ")}`,
      })),
  ];
  return { toCreate, links, findings };
}

/** Directus's answer when a create collides with a unique value another writer just wrote. */
const isDuplicate = (error: unknown) => error instanceof Error && error.message.includes('"RECORD_NOT_UNIQUE"');

export interface SessionLinkResult {
  sessionsMade: number;
  offeringsLinked: number;
  findings: ClubspotSyncAuditFinding[];
}

/** Reads what the rules need, makes the missing sessions, and links the offerings to them. */
export async function linkSessions(
  directus: DirectusClient,
  mirrors: Pick<SessionLinkInput, "clubspotSessions" | "camps">,
): Promise<SessionLinkResult> {
  const all = { limit: -1 } as const;
  const [offerings, sessions, forms, products, programs, raceTeams] = await Promise.all([
    directus.readItems<LinkOffering>("offerings", {
      ...all,
      fields: [
        "id",
        "product_id",
        "name",
        "starts_on",
        "ends_on",
        "clubspot_class_id",
        "clubspot_session_id",
        "session_id",
      ],
    }),
    directus.readItems<CatalogSession>("sessions", {
      ...all,
      fields: ["id", "name", "starts_on", "ends_on", "registration_form_id", "clubspot_session_id"],
    }),
    directus.readItems<SessionLinkInput["forms"][number]>("registration_forms", {
      ...all,
      fields: ["id", "clubspot_camp_id"],
    }),
    directus.readItems<SessionLinkInput["products"][number]>("products", { ...all, fields: ["id", "name"] }),
    directus.readItems<SessionLinkInput["programs"][number]>("programs", {
      ...all,
      fields: ["product_id", "program_group_id"],
    }),
    directus.readItems<{ program_group_id: string }>("race_teams", { ...all, fields: ["program_group_id"] }),
  ]);
  const plan = planSessionLinks({
    ...mirrors,
    offerings,
    sessions,
    forms,
    products,
    programs,
    raceTeamGroups: raceTeams.map((r) => r.program_group_id),
  });

  // Each made session's ID, which is another run's when that run made it first.
  const idOf = new Map<string, string>();
  for (const session of plan.toCreate) {
    try {
      await directus.createItems<CatalogSession>("sessions", [session]);
      idOf.set(session.id, session.id);
    } catch (error) {
      // An overlapping run made it first: link to theirs.
      if (!isDuplicate(error)) throw error;
      const [theirs] = await directus.readItems<{ id: string }>("sessions", {
        fields: ["id"],
        filter: { clubspot_session_id: { _eq: session.clubspot_session_id! } },
        limit: 1,
      });
      if (theirs !== undefined) idOf.set(session.id, theirs.id);
    }
  }
  let offeringsLinked = 0;
  const made = new Set(plan.toCreate.map((s) => s.id));
  for (const { offeringId, sessionId } of plan.links) {
    const id = made.has(sessionId) ? idOf.get(sessionId) : sessionId;
    if (id === undefined) continue;
    await directus.updateItem<LinkOffering>("offerings", offeringId, { session_id: id });
    offeringsLinked++;
  }
  return { sessionsMade: idOf.size, offeringsLinked, findings: plan.findings };
}
