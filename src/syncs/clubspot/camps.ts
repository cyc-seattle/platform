import { Camp, CampClass, Club, LoggedQuery, queryCampRegistrationRules } from "@cyc-seattle/clubspot-sdk";
import { findAll } from "./parse-paging.ts";
import { type ClubspotWindows } from "./registration-windows.ts";

/**
 * Lists every non-archived camp for a club - the set of camps the sync considers each run.
 * Matches the query in `cyc-seattle/admin-functions` (`src/camps.ts`). Includes `chartOfAccounts`
 * so `planCamps` can read its `code` rather than an unfetched pointer.
 */
export async function discoverCamps(clubId: string): Promise<Camp[]> {
  const club = await new LoggedQuery(Club).get(clubId);

  return findAll(
    new LoggedQuery(Camp).equalTo("clubObject", club).equalTo("archived", false).include("chartOfAccounts"),
  );
}

/** One of Clubspot's entry fees, which the SDK leaves untyped. */
interface EntryFeeFields {
  fee?: number;
  campSessionObject?: { id: string };
  archived?: boolean;
}

/**
 * The club's camps that aren't archived, their registration windows that aren't, and their classes' live entry fees
 * (`registration-windows.ts`).
 */
export async function discoverRegistrationWindows(clubId: string): Promise<ClubspotWindows> {
  const club = await new LoggedQuery(Club).get(clubId);
  const [camps, rules] = await Promise.all([discoverCamps(clubId), findAll(queryCampRegistrationRules(club))]);
  const classes = await findAll(new LoggedQuery(CampClass).containedIn("campObject", camps).include("entryFeesArray"));
  return {
    classIds: classes.map((campClass) => campClass.id),
    fees: classes.flatMap((campClass) =>
      (campClass.get("entryFeesArray") ?? []).flatMap((entryFee) => {
        const fields = entryFee.attributes as EntryFeeFields;
        if (fields.archived) return [];
        return [
          {
            classId: campClass.id,
            sessionId: fields.campSessionObject?.id ?? null,
            feeCents: fields.fee ?? null,
            createdAt: entryFee.createdAt?.toISOString() ?? "",
          },
        ];
      }),
    ),
    camps: camps.map((camp) => ({
      id: camp.id,
      registration_status: camp.get("registration_status") ?? null,
      registration_closed: camp.get("registration_closed") ?? false,
    })),
    rules: rules.flatMap((rule) => {
      const camp = rule.get("campObject");
      if (camp === undefined) return [];
      return [
        {
          id: rule.id,
          campId: camp.id,
          isDefault: rule.get("default") ?? false,
          classIds: (rule.get("campClassObjects") ?? []).map((campClass) => campClass.id),
          startsAt: rule.get("startDate")?.toISOString() ?? null,
          endsAt: rule.get("endDate")?.toISOString() ?? null,
          createdAt: rule.createdAt?.toISOString() ?? "",
        },
      ];
    }),
  };
}
