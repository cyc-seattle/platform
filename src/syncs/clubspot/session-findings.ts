import { type DirectusClient } from "../runtime/index.ts";
import { type ClubspotSyncAuditFinding } from "./audit.ts";
import { optionName, shortDates } from "./catalog-names.ts";
import { type NamingClubspotSession, nameSessions } from "./session-names.ts";

/**
 * `session_to_name` findings: a catalog session linked to Clubspot that the maintainer's naming rules can't name
 * cleanly, still under the name they give it, until staff rename it (cyc-seattle/platform#430). Staff make the
 * links: Sync from plan makes the catalog sessions, and staff set each one's Clubspot session.
 */

export interface SessionOffering {
  id: string;
  product_id: string;
  session_id: string;
}

export interface CatalogSession {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
  registration_form_id: string | null;
  clubspot_session_id: string | null;
}

export interface SessionFindingInput {
  clubspotSessions: readonly NamingClubspotSession[];
  camps: readonly { id: string; name: string }[];
  offerings: readonly SessionOffering[];
  sessions: readonly CatalogSession[];
  products: readonly { id: string; name: string }[];
  programs: readonly { product_id: string; program_group_id: string | null }[];
  raceTeamGroups: readonly string[];
}

/**
 * Names every Clubspot-linked session by the rules, from Clubspot's session and the products in it, and reports each
 * the rules leave to decide whose stored name is the one they give. A name another session on its form already has,
 * for a program they share, takes its choice, else its dates, as a name staff would be asked to fix.
 */
export function findSessionsToName(input: SessionFindingInput): ClubspotSyncAuditFinding[] {
  const clubspotById = new Map(input.clubspotSessions.map((c) => [c.id, c]));
  const linked = input.sessions.filter((s) => s.clubspot_session_id !== null);
  const named = linked.map((s) => ({ ...s }));
  const sessionOf = new Map(input.offerings.map((o) => [o.id, o.session_id]));
  const { sourceOf, toDecide } = nameSessions(
    {
      sessions: [...input.clubspotSessions],
      // An offering's name was its own until its session's replaced it, so the rules name by Clubspot's.
      offerings: input.offerings.map((o) => ({ id: o.id, product_id: o.product_id, name: null })),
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
  for (const offering of input.offerings)
    productsIn.set(offering.session_id, (productsIn.get(offering.session_id) ?? new Set()).add(offering.product_id));
  const clashes = (a: CatalogSession, name: string) =>
    input.sessions.some(
      (b) =>
        b.id !== a.id &&
        b.registration_form_id !== null &&
        b.registration_form_id === a.registration_form_id &&
        b.name.toLowerCase() === name.toLowerCase() &&
        [...(productsIn.get(a.id) ?? [])].some((p) => productsIn.get(b.id)?.has(p)),
    );
  for (const session of named) {
    if (!clashes(session, session.name)) continue;
    const option = optionName(sourceOf.get(session.id) ?? "");
    session.name =
      option !== undefined && option !== session.name && !clashes(session, option)
        ? option
        : `${session.name}, ${shortDates(session.starts_on, session.ends_on)}`;
  }

  const stored = new Map(input.sessions.map((s) => [s.id, s.name]));
  return toDecide
    .filter(({ session }) => stored.get(session.id) === session.name)
    .map(({ session, tried }) => ({
      source: "clubspot-sync",
      kind: "session_to_name" as const,
      subject: session.id,
      detail: `Session "${session.name}" (${session.id}): the naming rules can't name it cleanly, so rename it. They tried: ${tried.join("; ")}`,
    }));
}

/** Reads what the rules need, and returns the sessions to name. */
export async function sessionNameFindings(
  directus: DirectusClient,
  mirrors: Pick<SessionFindingInput, "clubspotSessions" | "camps">,
): Promise<ClubspotSyncAuditFinding[]> {
  const all = { limit: -1 } as const;
  const [offerings, sessions, products, programs, raceTeams] = await Promise.all([
    directus.readItems<SessionOffering>("offerings", { ...all, fields: ["id", "product_id", "session_id"] }),
    directus.readItems<CatalogSession>("sessions", {
      ...all,
      fields: ["id", "name", "starts_on", "ends_on", "registration_form_id", "clubspot_session_id"],
    }),
    directus.readItems<SessionFindingInput["products"][number]>("products", { ...all, fields: ["id", "name"] }),
    directus.readItems<SessionFindingInput["programs"][number]>("programs", {
      ...all,
      fields: ["product_id", "program_group_id"],
    }),
    directus.readItems<{ program_group_id: string }>("race_teams", { ...all, fields: ["program_group_id"] }),
  ]);
  return findSessionsToName({
    ...mirrors,
    offerings,
    sessions,
    products,
    programs,
    raceTeamGroups: raceTeams.map((r) => r.program_group_id),
  });
}
