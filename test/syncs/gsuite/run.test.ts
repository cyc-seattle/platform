import { describe, it, expect, vi, afterEach } from "vitest";
import winston from "winston";
import { withCrew } from "./crew-seed.ts";
import { DirectusClient, SyncQueue } from "../../../src/syncs/runtime/index.ts";
import {
  type AddMemberResult,
  type Group,
  type GroupMember,
  type GroupRole,
  type GroupSettings,
  type RemoveMemberResult,
  resolveGroupSettingsTemplate,
} from "@cyc-seattle/gsuite-sdk";
import { type SettingsReader } from "../../../src/syncs/gsuite/audit-settings.ts";
import { type DirectoryReader } from "../../../src/syncs/gsuite/audit-writer.ts";
import { type MemberAdder, type MemberRemover } from "../../../src/syncs/gsuite/directory-writer.ts";
import { type GroupDirectoryReader } from "../../../src/syncs/gsuite/discovery-writer.ts";
import {
  enqueueAudit,
  enqueueDiscovery,
  enqueueRaceTeamGroups,
  enqueueGroupNesting,
  enqueueGroupOwners,
  enqueueGroupSettings,
  runGroupSync,
  sharedMembershipSnapshot,
} from "../../../src/syncs/gsuite/run.ts";
import { type SettingsApplier } from "../../../src/syncs/gsuite/settings-writer.ts";
import { filterFromParams, matchesFilter } from "../fake-filter.ts";
import { type DirectusFilter } from "../../../src/syncs/runtime/client.ts";

// This package's tsconfig has no DOM lib, so the ambient `RequestInit` resolves to an empty
// structural type rather than undici's real one (see @cyc-seattle/directus's client.ts). This
// local alias covers the fields these tests assert on from a captured fetch-mock call.
type FetchInit = { method?: string; body?: unknown };

const baseUrl = "https://directus.example.com";
const token = "test-token";
const customer = "C01yd45n0";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

/** A stateful in-memory Directus stand-in, matching clubspot-sync's `sync-run.test.ts` fixture:
 * good enough to exercise the queue's enqueue/claim cycle, which a mock that only echoes each call
 * back can't. */
function makeDirectusStore(seed: Partial<Record<string, Record<string, unknown>[]>> = {}) {
  const tables = new Map<string, Record<string, unknown>[]>(
    Object.entries(withCrew(seed)).map(([collection, rows]) => [collection, (rows ?? []).map((row) => ({ ...row }))]),
  );
  let nextId = 1;

  function table(collection: string): Record<string, unknown>[] {
    if (!tables.has(collection)) {
      tables.set(collection, []);
    }
    return tables.get(collection)!;
  }

  const fetchMock = vi.fn(async (url: string, init?: FetchInit) => {
    const method = init?.method ?? "GET";
    const parsed = new URL(url);
    const [, , collection, id] = parsed.pathname.split("/");

    if (method === "GET") {
      const rows = table(collection!).filter((row) => matchesFilter(row, filterFromParams(parsed.searchParams)));
      return jsonResponse(200, { data: rows });
    }
    if (method === "POST") {
      const items = JSON.parse(init!.body as string) as Record<string, unknown>[];
      const created = items.map((item) => ({ id: `generated-${nextId++}`, ...item }));
      table(collection!).push(...created);
      return jsonResponse(200, { data: created });
    }
    if (method === "PATCH" && id === undefined) {
      // An update by query, as the queue claims a task.
      const { query, data } = JSON.parse(init!.body as string) as {
        query: { filter: DirectusFilter };
        data: Record<string, unknown>;
      };
      const rows = table(collection!);
      const updated = rows.flatMap((row, index) =>
        matchesFilter(row, query.filter) ? [(rows[index] = { ...row, ...data })] : [],
      );
      return jsonResponse(200, { data: updated });
    }
    if (method === "PATCH") {
      const patch = JSON.parse(init!.body as string) as Record<string, unknown>;
      const rows = table(collection!);
      const index = rows.findIndex((row) => row["id"] === id);
      if (index === -1) {
        return jsonResponse(200, { data: patch });
      }
      rows[index] = { ...rows[index], ...patch };
      return jsonResponse(200, { data: rows[index] });
    }
    if (method === "DELETE" && id !== undefined) {
      tables.set(
        collection!,
        table(collection!).filter((row) => row["id"] !== id),
      );
    }
    return jsonResponse(204, undefined);
  });

  return { fetchMock, tables };
}

function recordingAdder(): MemberAdder & { calls: [string, string, GroupRole][] } {
  const calls: [string, string, GroupRole][] = [];
  return {
    calls,
    async addMember(groupKey: string, email: string, role: GroupRole): Promise<AddMemberResult> {
      calls.push([groupKey, email, role]);
      return "added";
    },
  };
}

function recordingRemover(): MemberRemover & { calls: [string, string][] } {
  const calls: [string, string][] = [];
  return {
    calls,
    async removeMember(groupKey: string, email: string): Promise<RemoveMemberResult> {
      calls.push([groupKey, email]);
      return "removed";
    },
  };
}

function recordingSettingsApplier(): SettingsApplier & { calls: [string, GroupSettings][] } {
  const calls: [string, GroupSettings][] = [];
  return {
    calls,
    async patchSettings(groupEmail: string, settings: GroupSettings): Promise<GroupSettings> {
      calls.push([groupEmail, settings]);
      return settings;
    },
  };
}

/** Every group exists, with no live members and nothing new to discover - the audit and discovery
 * passes' reads have nothing to flag or add by default in these fixtures, which are about the
 * write passes, not those two. */
function fakeDirectory(
  overrides: Partial<DirectoryReader & GroupDirectoryReader> = {},
): DirectoryReader & GroupDirectoryReader {
  return {
    async getGroup(groupKey: string): Promise<Group | null> {
      return { id: groupKey, email: groupKey };
    },
    async listMembers(): Promise<GroupMember[]> {
      return [];
    },
    async getMember(): Promise<GroupMember | null> {
      return null;
    },
    async listGroups(): Promise<Group[]> {
      return [];
    },
    ...overrides,
  };
}

/** Mirrors a test's seeded `google_groups` rows back as `listGroups`' live Workspace list, so
 * discovery finds every row already matched and makes no changes - `planGroupUpserts` throws on an
 * empty live list, so a `runGroupSync` test with `google_groups` rows to preserve must supply this
 * rather than `fakeDirectory`'s empty default. */
function liveGroupsFrom(tables: Map<string, Record<string, unknown>[]>): Group[] {
  const rows = (tables.get("google_groups") ?? []) as { id?: string; email: string; name?: string }[];
  return rows.map((row) => {
    const group: Group = { id: row.id ?? row.email, email: row.email };
    if (row.name) {
      group.name = row.name;
    }
    return group;
  });
}

function fakeSettingsReader(overrides: Partial<SettingsReader> = {}): SettingsReader {
  return {
    async getSettings(): Promise<GroupSettings> {
      return {};
    },
    ...overrides,
  };
}

const now = new Date("2026-06-15T00:00:00Z");

describe("enqueueRaceTeamGroups", () => {
  it("enqueues every race team with a Google Group, regardless of whether it has a due class", async () => {
    // A team's only current activity can be a Crew term - off-season, or with no class yet - and it
    // must still get a task (cyc-seattle/isthmia#149 step 14a).
    const { fetchMock } = makeDirectusStore({
      programs: [
        { id: "program-with-due-class", program_group_id: "pg-program-with-due-class" },
        { id: "program-with-past-class", program_group_id: "pg-program-with-past-class" },
        { id: "program-with-no-class", program_group_id: "pg-program-with-no-class" },
        { id: "program-no-group", program_group_id: null },
      ],
      race_teams: [
        { id: "team-with-due-class", program_group_id: "pg-program-with-due-class", google_group_id: "group-1" },
        { id: "team-with-past-class", program_group_id: "pg-program-with-past-class", google_group_id: "group-1" },
        { id: "team-with-no-class", program_group_id: "pg-program-with-no-class", google_group_id: "group-1" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueRaceTeamGroups(now, directus, queue);

    expect(taskIds).toHaveLength(3);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([
      { key: "gsuite-sync:sync_race_team_members:team-with-due-class" },
      { key: "gsuite-sync:sync_race_team_members:team-with-past-class" },
      { key: "gsuite-sync:sync_race_team_members:team-with-no-class" },
    ]);
  });

  it("enqueues a separate task per race team even when two teams share one Google Group", async () => {
    const { fetchMock } = makeDirectusStore({
      programs: [
        { id: "program-1", program_group_id: "pg-program-1" },
        { id: "program-2", program_group_id: "pg-program-2" },
      ],
      race_teams: [
        { id: "team-1", program_group_id: "pg-program-1", google_group_id: "shared-group" },
        { id: "team-2", program_group_id: "pg-program-2", google_group_id: "shared-group" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueRaceTeamGroups(now, directus, queue);

    expect(taskIds).toHaveLength(2);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([
      { key: "gsuite-sync:sync_race_team_members:team-1" },
      { key: "gsuite-sync:sync_race_team_members:team-2" },
    ]);
  });

  it("skips a race team whose Google Group points at an archived row", async () => {
    const { fetchMock } = makeDirectusStore({
      programs: [
        { id: "program-live", program_group_id: "pg-program-live" },
        { id: "program-archived", program_group_id: "pg-program-archived" },
      ],
      race_teams: [
        { id: "team-live", program_group_id: "pg-program-live", google_group_id: "group-live" },
        { id: "team-archived", program_group_id: "pg-program-archived", google_group_id: "group-archived" },
      ],
      google_groups: [
        { id: "group-live", email: "live@cyccommunitysailing.org", archived: false },
        { id: "group-archived", email: "gone@cyccommunitysailing.org", archived: true },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueRaceTeamGroups(now, directus, queue);

    expect(taskIds).toHaveLength(1);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([{ key: "gsuite-sync:sync_race_team_members:team-live" }]);
  });
});

describe("enqueueGroupSettings", () => {
  it("enqueues only groups with a settings_template set", async () => {
    const { fetchMock } = makeDirectusStore({
      google_groups: [
        {
          id: "group-1",
          email: "class@cyccommunitysailing.org",
          settings_template: "participants",
        },
        { id: "group-2", email: "other@cyccommunitysailing.org", settings_template: null },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueGroupSettings(now, directus, queue);

    expect(taskIds).toHaveLength(1);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([{ key: "gsuite-sync:sync_group_settings:group-1" }]);
  });

  it("skips an archived group even with a settings_template set", async () => {
    const { fetchMock } = makeDirectusStore({
      google_groups: [
        { id: "group-1", email: "gone@cyccommunitysailing.org", settings_template: "participants", archived: true },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueGroupSettings(now, directus, queue);

    expect(taskIds).toHaveLength(0);
  });
});

describe("enqueueGroupNesting", () => {
  it("enqueues only groups whose parent_id resolves to another group", async () => {
    const { fetchMock } = makeDirectusStore({
      google_groups: [
        { id: "program-1", email: "program@cyccommunitysailing.org", parent_id: null },
        { id: "class-1", email: "class@cyccommunitysailing.org", parent_id: "program-1" },
        { id: "class-2", email: "orphan@cyccommunitysailing.org", parent_id: "missing" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueGroupNesting(now, directus, queue);

    expect(taskIds).toHaveLength(1);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([{ key: "gsuite-sync:sync_group_nesting:class-1" }]);
  });
});

describe("enqueueGroupOwners", () => {
  it("enqueues one task per google_groups row", async () => {
    const { fetchMock } = makeDirectusStore({
      google_groups: [
        { id: "group-1", email: "a@cyccommunitysailing.org" },
        { id: "group-2", email: "b@cyccommunitysailing.org" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueGroupOwners(now, directus, queue);

    expect(taskIds).toHaveLength(2);
  });

  it("skips an archived group", async () => {
    const { fetchMock } = makeDirectusStore({
      google_groups: [
        { id: "group-1", email: "a@cyccommunitysailing.org" },
        { id: "group-2", email: "gone@cyccommunitysailing.org", archived: true },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueGroupOwners(now, directus, queue);

    expect(taskIds).toHaveLength(1);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([{ key: "gsuite-sync:sync_group_owners:group-1" }]);
  });
});

describe("enqueueAudit", () => {
  it("enqueues exactly one task, regardless of how many groups or race teams exist", async () => {
    const { fetchMock } = makeDirectusStore({
      google_groups: [{ id: "group-1", email: "a@cyccommunitysailing.org" }],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueAudit(now, queue);

    expect(taskIds).toHaveLength(1);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([{ key: "gsuite-sync:sync_audit_findings:run" }]);
  });
});

describe("enqueueDiscovery", () => {
  it("enqueues exactly one task, on its own queue rather than gsuite-sync", async () => {
    const { fetchMock } = makeDirectusStore({});
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);

    const taskIds = await enqueueDiscovery(now, queue);

    expect(taskIds).toHaveLength(1);
    const tasks = await directus.readItems("sync_tasks", { limit: -1 });
    expect(tasks).toMatchObject([{ key: "gsuite-sync-discovery:sync_group_discovery:run" }]);
  });
});

describe("runGroupSync", () => {
  it("makes a CRM group's Google Group hold exactly its members, and leaves its manager", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [{ id: "g-board", email: "board@cyccommunitysailing.org" }],
      groups: [{ id: "board", name: "Board of Directors", google_group_id: "g-board" }],
      group_members: [
        { id: "m1", group_id: "board", person_id: "p-new" },
        { id: "m2", group_id: "board", person_id: "p-kept" },
      ],
      people: [
        { id: "p-new", email: "new@example.com" },
        { id: "p-kept", email: "kept@example.com" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const adder = recordingAdder();
    const remover = recordingRemover();

    const result = await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder,
      remover,
      settingsApplier: recordingSettingsApplier(),
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
        async listMembers(groupKey: string) {
          return groupKey === "board@cyccommunitysailing.org"
            ? [
                { email: "kept@example.com", role: "MEMBER", type: "USER" },
                { email: "left@example.com", role: "MEMBER", type: "USER" },
                { email: "chair@example.com", role: "MANAGER", type: "USER" },
              ]
            : [];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(result.status).toBe("ok");
    expect(adder.calls).toEqual([["board@cyccommunitysailing.org", "new@example.com", "MEMBER"]]);
    expect(remover.calls).toEqual([["board@cyccommunitysailing.org", "left@example.com"]]);
  });

  it("takes someone whose term ended out of the team's group, and forgets their row, but keeps a family, a manager, and a sharing team's term holder", async () => {
    const membership = (id: string) => ({
      id: `m-${id}`,
      group_id: "group-1",
      person_id: id,
      email: `${id}@example.com`,
      added_at: "2026-01-01T00:00:00.000Z",
      removed_at: null,
    });
    const ended = { race_team_id: "team-1", ends_on: "2026-05-01" };
    const { fetchMock, tables } = makeDirectusStore({
      programs: [
        { id: "program-1", name: "J Pod", program_group_id: "pg-program-1" },
        { id: "program-2", name: "K Pod", program_group_id: "pg-program-2" },
      ],
      race_teams: [
        { id: "team-1", program_group_id: "pg-program-1", google_group_id: "group-1" },
        { id: "team-2", program_group_id: "pg-program-2", google_group_id: "group-1" },
      ],
      google_groups: [{ id: "group-1", email: "pods@cyccommunitysailing.org" }],
      clubspot_classes: [{ id: "class-1", camp_id: "camp-1", program_id: "program-1" }],
      clubspot_camps: [{ id: "camp-1", end_date: "2025-08-01" }],
      clubspot_registration_entries: [{ id: "e1", registration_id: "r1", class_id: "class-1", status: "confirmed" }],
      clubspot_registrations: [{ id: "r1", participant_id: "participant-r1" }],
      clubspot_participants: [{ id: "participant-r1", person_id: "parent" }],
      team_terms: [
        { person_id: "coach", ...ended },
        { person_id: "parent", ...ended },
        { person_id: "chair", ...ended },
        { person_id: "both", ...ended },
        { person_id: "both", race_team_id: "team-2" },
      ],
      people: ["coach", "parent", "chair", "both"].map((id) => ({ id, email: `${id}@example.com` })),
      google_group_memberships: ["coach", "parent", "both"].map(membership),
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const remover = recordingRemover();

    await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder: recordingAdder(),
      remover,
      settingsApplier: recordingSettingsApplier(),
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
        async listMembers() {
          return [
            { email: "coach@example.com", role: "MEMBER", type: "USER" },
            { email: "parent@example.com", role: "MEMBER", type: "USER" },
            { email: "chair@example.com", role: "MANAGER", type: "USER" },
            { email: "both@example.com", role: "MEMBER", type: "USER" },
          ];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
      raceTeamId: "team-1",
    });

    expect(remover.calls).toEqual([["pods@cyccommunitysailing.org", "coach@example.com"]]);
    expect(tables.get("google_group_memberships")!.map((row) => row["id"])).toEqual(["m-parent", "m-both"]);
  });

  it("only adds to a CRM group's Google Group when it would take out every plain member, unless allowed, and reports it", async () => {
    const seed = () =>
      makeDirectusStore({
        google_groups: [{ id: "g-board", email: "board@cyccommunitysailing.org" }],
        groups: [{ id: "board", name: "Board of Directors", google_group_id: "g-board" }],
        group_members: [{ id: "m1", group_id: "board", person_id: "p-new" }],
        people: [{ id: "p-new", email: "new@example.com" }],
      });
    const run = async (allowMassRemoval: boolean) => {
      const { fetchMock, tables } = seed();
      vi.stubGlobal("fetch", fetchMock);
      const directus = new DirectusClient(baseUrl, token);
      const adder = recordingAdder();
      const remover = recordingRemover();
      await runGroupSync({
        now,
        directus,
        queue: new SyncQueue(directus),
        adder,
        remover,
        settingsApplier: recordingSettingsApplier(),
        directory: fakeDirectory({
          async listGroups() {
            return liveGroupsFrom(tables);
          },
          async listMembers(groupKey: string) {
            return groupKey === "board@cyccommunitysailing.org"
              ? [
                  { email: "old1@example.com", role: "MEMBER", type: "USER" },
                  { email: "old2@example.com", role: "MEMBER", type: "USER" },
                ]
              : [];
          },
        }),
        settingsReader: fakeSettingsReader(),
        groupOwners: [],
        customer,
        allowMassRemoval,
      });
      return { adder, remover, tables };
    };

    const logged = (["info", "warn", "error"] as const).map((level) => vi.spyOn(winston, level).mockReturnThis());
    const held = await run(false);
    expect(held.adder.calls).toEqual([["board@cyccommunitysailing.org", "new@example.com", "MEMBER"]]);
    expect(held.remover.calls).toEqual([]);
    expect(held.tables.get("audit_findings")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "google_group_mass_removal", subject: "board@cyccommunitysailing.org" }),
      ]),
    );
    // Job output goes to Cloud Logging, so neither it nor a finding names a member (cyc-seattle/platform#509).
    const written = JSON.stringify([held.tables.get("audit_findings"), logged.map((spy) => spy.mock.calls)]);
    expect(written).toContain("Planned removals");
    for (const email of ["old1@example.com", "old2@example.com", "new@example.com"]) {
      expect(written).not.toContain(email);
    }
    for (const spy of logged) spy.mockRestore();

    const allowed = await run(true);
    expect(allowed.remover.calls).toEqual([
      ["board@cyccommunitysailing.org", "old1@example.com"],
      ["board@cyccommunitysailing.org", "old2@example.com"],
    ]);
  });

  it("fills a Google Group from neither a race team nor a CRM group when both fill it, and reports it", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      programs: [{ id: "program-1", name: "Double-handed", program_group_id: "pg-program-1" }],
      race_teams: [{ id: "team-1", program_group_id: "pg-program-1", google_group_id: "group-1" }],
      program_groups: [{ id: "pg-program-1", name: "Doublehanded Race Team" }],
      clubspot_classes: [{ id: "class-1", camp_id: "camp-1", program_id: "program-1" }],
      clubspot_camps: [{ id: "camp-1", end_date: null }],
      google_groups: [{ id: "group-1", email: "program-1@cyccommunitysailing.org" }],
      clubspot_registration_entries: [{ id: "e1", registration_id: "r1", class_id: "class-1", status: "confirmed" }],
      clubspot_registrations: [{ id: "r1", participant_id: "participant-r1" }],
      clubspot_participants: [{ id: "participant-r1", person_id: "participant" }],
      people: [
        { id: "participant", email: "participant@example.com" },
        { id: "p-board", email: "board@example.com" },
      ],
      groups: [{ id: "board", name: "Board of Directors", google_group_id: "group-1" }],
      group_members: [{ id: "m1", group_id: "board", person_id: "p-board" }],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const adder = recordingAdder();
    const remover = recordingRemover();

    await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder,
      remover,
      settingsApplier: recordingSettingsApplier(),
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
        async listMembers() {
          return [{ email: "someone@example.com", role: "MEMBER", type: "USER" }];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(adder.calls).toEqual([]);
    expect(remover.calls).toEqual([]);
    expect(tables.get("audit_findings")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "google_group_filled_twice",
          subject: "program-1@cyccommunitysailing.org",
          detail:
            "program-1@cyccommunitysailing.org is filled by the race team Doublehanded Race Team and the group Board of Directors, so the Google sync fills it from neither until only one does",
        }),
      ]),
    );
  });

  it("adds every planned race team member as MEMBER and reports the task as checked", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      programs: [{ id: "program-1", name: "Double-handed", program_group_id: "pg-program-1" }],
      race_teams: [{ id: "team-1", program_group_id: "pg-program-1", google_group_id: "group-1" }],
      clubspot_classes: [{ id: "class-1", camp_id: "camp-1", program_id: "program-1" }],
      clubspot_camps: [{ id: "camp-1", end_date: null }],
      google_groups: [{ id: "group-1", email: "program-1@cyccommunitysailing.org" }],
      clubspot_registration_entries: [{ id: "e1", registration_id: "r1", class_id: "class-1", status: "confirmed" }],
      clubspot_registrations: [{ id: "r1", participant_id: "participant-r1" }],
      clubspot_participants: [{ id: "participant-r1", person_id: "participant" }],
      people: [{ id: "participant", email: "participant@example.com" }],
      contacts: [],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    // tasksChecked also counts the discovery task, the owners pass's task for group-1 (which does
    // nothing here - groupOwners is empty), and the one audit task.
    expect(result).toEqual({ status: "ok", tasksChecked: 4, tasksFailed: 0 });
    expect(adder.calls).toEqual([["program-1@cyccommunitysailing.org", "participant@example.com", "MEMBER"]]);
    expect(tables.get("google_group_memberships")).toEqual([
      expect.objectContaining({
        group_id: "group-1",
        person_id: "participant",
        email: "participant@example.com",
        added_at: now.toISOString(),
        removed_at: null,
      }),
    ]);
  });

  it("doesn't re-add someone who left the group, and records that they left (cyc-seattle/isthmia#265)", async () => {
    const roleHolder = (id: string) => ({
      id: `pra-${id}`,
      person_id: id,
      race_team_id: "team-1",
      program_role_id: "parent-coordinator",
      starts_on: null,
      ends_on: null,
    });
    const membership = (id: string, removedAt: string | null) => ({
      id: `m-${id}`,
      group_id: "group-1",
      person_id: id,
      email: `${id}@example.com`,
      added_at: "2026-01-01T00:00:00.000Z",
      removed_at: removedAt,
    });
    const { fetchMock, tables } = makeDirectusStore({
      programs: [{ id: "program-1", name: "J Pod", program_group_id: "pg-program-1" }],
      race_teams: [{ id: "team-1", program_group_id: "pg-program-1", google_group_id: "group-1" }],
      google_groups: [{ id: "group-1", email: "j-pod@cyccommunitysailing.org" }],
      team_terms: ["left", "gone", "back", "new"].map(roleHolder),
      people: ["left", "gone", "back", "new"].map((id) => ({ id, email: `${id}@example.com` })),
      google_group_memberships: [
        membership("left", null),
        membership("gone", "2026-05-01T00:00:00.000Z"),
        membership("back", "2026-05-01T00:00:00.000Z"),
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const adder = recordingAdder();

    const result = await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder,
      remover: recordingRemover(),
      settingsApplier: recordingSettingsApplier(),
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
        async listMembers() {
          return [{ email: "back@example.com", role: "MEMBER", type: "USER" }];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(result.status).toBe("ok");
    expect(adder.calls).toEqual([["j-pod@cyccommunitysailing.org", "new@example.com", "MEMBER"]]);
    const rows = tables.get("google_group_memberships") as { person_id: string; removed_at: string | null }[];
    expect(Object.fromEntries(rows.map((row) => [row.person_id, row.removed_at]))).toEqual({
      left: now.toISOString(),
      gone: "2026-05-01T00:00:00.000Z",
      back: null,
      new: null,
    });
  });

  it("cancels a race team's task instead of failing when its group can't be found", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      programs: [{ id: "program-1", name: "Double-handed", program_group_id: "pg-program-1" }],
      race_teams: [{ id: "team-1", program_group_id: "pg-program-1", google_group_id: "missing-group" }],
      clubspot_classes: [{ id: "class-1", camp_id: "camp-1", program_id: "program-1" }],
      clubspot_camps: [{ id: "camp-1", end_date: null }],
      google_groups: [],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      // The team's own group row is deliberately absent; a group unrelated to it stands in for
      // the live Workspace list, since `planGroupUpserts` throws on an empty one.
      directory: fakeDirectory({
        async listGroups() {
          return [{ id: "unrelated-live", email: "unrelated@cyccommunitysailing.org" }];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    // Not a failure: the referenced google_groups row is gone, so retrying can never succeed.
    expect(result.status).toBe("ok");
    expect(result.tasksFailed).toBe(0);
    expect(adder.calls).toEqual([]);
    const tasks = tables.get("sync_tasks") as { key: string; status: string }[];
    expect(tasks).toContainEqual(
      expect.objectContaining({ key: "gsuite-sync:sync_race_team_members:team-1", status: "cancelled" }),
    );
  });

  it("adds both teams' term holders when two race teams share one Google Group", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [{ id: "shared-group", email: "shared@cyccommunitysailing.org" }],
      programs: [
        { id: "program-1", name: "Double-handed", program_group_id: "pg-program-1" },
        { id: "program-2", name: "Single-handed", program_group_id: "pg-program-2" },
      ],
      race_teams: [
        { id: "team-1", program_group_id: "pg-program-1", google_group_id: "shared-group" },
        { id: "team-2", program_group_id: "pg-program-2", google_group_id: "shared-group" },
      ],
      clubspot_classes: [
        { id: "class-1", camp_id: "camp-1", program_id: "program-1" },
        { id: "class-2", camp_id: "camp-1", program_id: "program-2" },
      ],
      clubspot_camps: [{ id: "camp-1", end_date: null }],
      team_terms: [
        {
          id: "pra-1",
          person_id: "manager-1",
          race_team_id: "team-1",
          program_role_id: "parent-coordinator",
          starts_on: null,
          ends_on: null,
        },
        {
          id: "pra-2",
          person_id: "manager-2",
          race_team_id: "team-2",
          program_role_id: "parent-coordinator",
          starts_on: null,
          ends_on: null,
        },
      ],
      people: [
        { id: "manager-1", email: "manager1@example.com" },
        { id: "manager-2", email: "manager2@example.com" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(result.status).toBe("ok");
    expect(adder.calls).toContainEqual(["shared@cyccommunitysailing.org", "manager1@example.com", "MEMBER"]);
    expect(adder.calls).toContainEqual(["shared@cyccommunitysailing.org", "manager2@example.com", "MEMBER"]);
  });

  it("syncs only one race team's members when given its id, without the queue or the other passes", async () => {
    const roleHolder = (team: string) => ({
      id: `pra-${team}`,
      person_id: `coach-${team}`,
      race_team_id: team,
      program_role_id: "coach",
      starts_on: null,
      ends_on: null,
    });
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [
        { id: "group-1", email: "one@cyccommunitysailing.org", settings_template: "program" },
        { id: "group-2", email: "two@cyccommunitysailing.org", settings_template: "program" },
      ],
      programs: [
        { id: "program-1", name: "Double-handed", program_group_id: "pg-program-1" },
        { id: "program-2", name: "Single-handed", program_group_id: "pg-program-2" },
      ],
      race_teams: [
        { id: "team-1", program_group_id: "pg-program-1", google_group_id: "group-1" },
        { id: "team-2", program_group_id: "pg-program-2", google_group_id: "group-2" },
      ],
      team_terms: [roleHolder("team-1"), roleHolder("team-2")],
      people: [
        { id: "coach-team-1", email: "coach1@example.com" },
        { id: "coach-team-2", email: "coach2@example.com" },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();
    const listGroups = vi.fn(async () => liveGroupsFrom(tables));

    const result = await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({ listGroups }),
      settingsReader: fakeSettingsReader(),
      groupOwners: ["owner@example.com"],
      customer,
      raceTeamId: "team-1",
    });

    expect(result).toEqual({ status: "ok", tasksChecked: 1, tasksFailed: 0 });
    expect(adder.calls).toEqual([["one@cyccommunitysailing.org", "coach1@example.com", "MEMBER"]]);
    expect(settingsApplier.calls).toEqual([]);
    expect(listGroups).not.toHaveBeenCalled();
    expect(tables.get("sync_tasks") ?? []).toEqual([]);
  });

  it("fails a one-team run whose team has no group", async () => {
    const { fetchMock } = makeDirectusStore({
      race_teams: [{ id: "team-1", program_group_id: "pg-1", google_group_id: null }],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);

    const result = await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder: recordingAdder(),
      remover: recordingRemover(),
      settingsApplier: recordingSettingsApplier(),
      directory: fakeDirectory(),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
      raceTeamId: "team-1",
    });

    expect(result).toEqual({ status: "failed", tasksChecked: 1, tasksFailed: 1 });
  });

  it("enqueues and adds a term holder for a race team with no class at all (cyc-seattle/isthmia#149 step 14a)", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [{ id: "group-1", email: "offseason@cyccommunitysailing.org" }],
      programs: [{ id: "program-1", name: "Off-season", program_group_id: "pg-program-1" }],
      race_teams: [{ id: "team-1", program_group_id: "pg-program-1", google_group_id: "group-1" }],
      team_terms: [
        {
          id: "pra-1",
          person_id: "lead",
          race_team_id: "team-1",
          program_role_id: "program-lead",
          starts_on: null,
          ends_on: null,
        },
      ],
      people: [{ id: "lead", email: "lead@example.com" }],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(result.status).toBe("ok");
    expect(adder.calls).toContainEqual(["offseason@cyccommunitysailing.org", "lead@example.com", "MEMBER"]);
    const memberTask = (tables.get("sync_tasks") as { key: string; status: string }[]).find(
      (task) => task.key === "gsuite-sync:sync_race_team_members:team-1",
    );
    expect(memberTask).toMatchObject({ status: "done" });
  });

  it.each([
    // A race team's task left over from a prior run, whose team has since been deleted.
    ["sync_race_team_members", "ghost-team"],
    // A program's task from before race teams filled Google Groups: no handler would stop the run.
    ["sync_program_members", "ghost-program"],
  ])("accounts for a %s task claimed this run even though it wasn't enqueued this run", async (kind, target) => {
    // `enqueueRaceTeamGroups` won't re-enqueue it, but it's still pending and due.
    const { fetchMock, tables } = makeDirectusStore({
      sync_tasks: [
        {
          id: "orphan-task",
          queue: "gsuite-sync",
          kind,
          key: `gsuite-sync:${kind}:${target}`,
          parent_id: null,
          status: "pending",
          attempts: 0,
          max_attempts: 5,
          run_after: null,
          last_error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      // No google_groups row to preserve here - one unrelated live group stands in, since
      // `planGroupUpserts` throws on an empty live list. Discovery creates a row for it, which
      // picks up its own owners task below.
      directory: fakeDirectory({
        async listGroups() {
          return [{ id: "unrelated-live", email: "unrelated@cyccommunitysailing.org" }];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    // Discovery, the orphan, the newly-discovered group's owners task, and audit.
    expect(result.tasksChecked).toBe(4);
    expect(result.status).toBe("ok");
    expect(result.tasksFailed).toBe(0);
    const orphan = (tables.get("sync_tasks") as { id: string; status: string }[]).find(
      (task) => task.id === "orphan-task",
    );
    expect(orphan?.status).toBe("cancelled");
  });

  it("cancels a leftover settings task whose group has since been archived, without patching it", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [
        {
          id: "gone-group",
          email: "gone@cyccommunitysailing.org",
          name: null,
          description: null,
          settings_template: "participants",
          parent_id: null,
          archived: true,
        },
      ],
      sync_tasks: [
        {
          id: "leftover-task",
          queue: "gsuite-sync",
          kind: "sync_group_settings",
          key: "gsuite-sync:sync_group_settings:gone-group",
          parent_id: null,
          status: "pending",
          attempts: 1,
          max_attempts: 5,
          run_after: null,
          last_error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const settingsApplier = recordingSettingsApplier();

    await runGroupSync({
      now,
      directus,
      queue: new SyncQueue(directus),
      adder: recordingAdder(),
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({
        async listGroups() {
          return [{ id: "unrelated-live", email: "unrelated@cyccommunitysailing.org" }];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(settingsApplier.calls.map(([email]) => email)).not.toContain("gone@cyccommunitysailing.org");
    const leftover = (tables.get("sync_tasks") as { id: string; status: string }[]).find(
      (task) => task.id === "leftover-task",
    );
    expect(leftover?.status).toBe("cancelled");
  });

  it("applies settings, nests a group under its team's group, adds a current term holder, and adds every configured owner", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [
        { id: "program-group", email: "program@cyccommunitysailing.org", settings_template: null, parent_id: null },
        {
          id: "nested-group",
          email: "nested@cyccommunitysailing.org",
          settings_template: "participants",
          parent_id: "program-group",
        },
      ],
      programs: [{ id: "program-1", name: "Double-handed", program_group_id: "pg-program-1" }],
      race_teams: [{ id: "team-1", program_group_id: "pg-program-1", google_group_id: "program-group" }],
      clubspot_classes: [{ id: "class-1", camp_id: "camp-1", program_id: "program-1" }],
      clubspot_camps: [{ id: "camp-1", end_date: null }],
      team_terms: [
        {
          id: "pra-1",
          person_id: "coordinator",
          race_team_id: "team-1",
          program_role_id: "parent-coordinator",
          starts_on: null,
          ends_on: null,
        },
      ],
      people: [{ id: "coordinator", email: "coordinator@example.com" }],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({
        async listGroups() {
          return liveGroupsFrom(tables);
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: ["master@cyccommunitysailing.org"],
      customer,
    });

    expect(result.status).toBe("ok");
    expect(settingsApplier.calls).toEqual([
      ["nested@cyccommunitysailing.org", resolveGroupSettingsTemplate("participants")],
    ]);
    expect(adder.calls).toContainEqual(["program@cyccommunitysailing.org", "nested@cyccommunitysailing.org", "MEMBER"]);
    expect(adder.calls).toContainEqual(["program@cyccommunitysailing.org", "coordinator@example.com", "MEMBER"]);
    expect(adder.calls).toContainEqual(["program@cyccommunitysailing.org", "master@cyccommunitysailing.org", "OWNER"]);
    expect(adder.calls).toContainEqual(["nested@cyccommunitysailing.org", "master@cyccommunitysailing.org", "OWNER"]);
  });

  it("fails the run instead of silently skipping a group whose settings_template name is unrecognized", async () => {
    const { fetchMock, tables } = makeDirectusStore({
      google_groups: [
        { id: "group-1", email: "class@cyccommunitysailing.org", settings_template: "bogus", parent_id: null },
      ],
    });
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory(),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(result.status).toBe("failed");
    expect(result.tasksFailed).toBeGreaterThan(0);
    expect(settingsApplier.calls).toEqual([]);
    const settingsTask = (tables.get("sync_tasks") as { key: string; status: string; last_error: string }[]).find(
      (task) => task.key === "gsuite-sync:sync_group_settings:group-1",
    );
    // "pending" (still retrying), not "cancelled" - a typo isn't a precondition that evaporated.
    expect(settingsTask).toMatchObject({ status: "pending" });
    expect(settingsTask?.last_error).toMatch(/Unknown Google Group settings template "bogus"/);
  });

  it("discovers a new Google Group into google_groups, on its own queue ahead of the other passes", async () => {
    const { fetchMock, tables } = makeDirectusStore({});
    vi.stubGlobal("fetch", fetchMock);
    const directus = new DirectusClient(baseUrl, token);
    const queue = new SyncQueue(directus);
    const adder = recordingAdder();
    const settingsApplier = recordingSettingsApplier();

    const result = await runGroupSync({
      now,
      directus,
      queue,
      adder,
      remover: recordingRemover(),
      settingsApplier,
      directory: fakeDirectory({
        async listGroups() {
          return [{ id: "live-1", email: "staff@cyccommunitysailing.org", name: "Staff" }];
        },
      }),
      settingsReader: fakeSettingsReader(),
      groupOwners: [],
      customer,
    });

    expect(result.status).toBe("ok");
    expect(tables.get("google_groups")).toMatchObject([{ email: "staff@cyccommunitysailing.org", name: "Staff" }]);
    const discoveryTasks = (tables.get("sync_tasks") as { queue: string; kind: string; status: string }[]).filter(
      (task) => task.queue === "gsuite-sync-discovery",
    );
    expect(discoveryTasks).toMatchObject([{ kind: "sync_group_discovery", status: "done" }]);
  });
});

describe("sharedMembershipSnapshot", () => {
  function countReads(
    fetchMock: { mock: { calls: [string, (FetchInit | undefined)?][] } },
    collection: string,
  ): number {
    return fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === `/items/${collection}`).length;
  }

  it("reads each collection once, however many tasks ask for it", async () => {
    const { fetchMock } = makeDirectusStore({ programs: [{ id: "program-1" }] });
    vi.stubGlobal("fetch", fetchMock);
    const snapshot = sharedMembershipSnapshot(new DirectusClient(baseUrl, token));

    const [first, second] = await Promise.all([snapshot(), snapshot()]);
    await snapshot();

    expect(first).toBe(second);
    expect(first.programs).toEqual([{ id: "program-1" }]);
    expect(countReads(fetchMock, "programs")).toBe(1);
    expect(countReads(fetchMock, "clubspot_registration_entries")).toBe(1);
  });

  it("reads again after a failed read, rather than failing every later task", async () => {
    const { fetchMock } = makeDirectusStore({ programs: [{ id: "program-1" }] });
    const failOnce = vi.fn(async (url: string, init?: FetchInit) =>
      failOnce.mock.calls.length === 1
        ? jsonResponse(400, { errors: [{ message: "bad request" }] })
        : fetchMock(url, init),
    );
    vi.stubGlobal("fetch", failOnce);
    const snapshot = sharedMembershipSnapshot(new DirectusClient(baseUrl, token));

    await expect(snapshot()).rejects.toThrow();
    await expect(snapshot()).resolves.toMatchObject({ programs: [{ id: "program-1" }] });
  });
});
