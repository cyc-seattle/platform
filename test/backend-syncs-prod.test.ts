import * as pulumi from "@pulumi/pulumi";
import { beforeAll, describe, expect, it } from "vitest";
import { requestsAutopilotRaises } from "./autopilot.ts";

// The syncs in backend's prod stack.

const platform = {
  project: "test-project",
  projectNumber: "123",
  region: "us-west1",
  cluster: "cluster",
  clusterEndpoint: "cluster.example.com",
  namespace: "prod",
  gateway: { name: "gateway", namespace: "infra" },
  domain: "example.com",
  sqlConnectionName: "test-project:us-west1:cyc-prod",
  sqlHost: "10.1.2.4",
  gatewayAddress: "203.0.113.1",
  registry: "us-west1-docker.pkg.dev/test-project/images",
  alertChannels: ["projects/example-project/notificationChannels/1"],
};

interface Registered {
  type: string;
  name: string;
  inputs: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const resources: Registered[] = [];
const calls: { token: string; inputs: Record<string, unknown> }[] = [];

pulumi.runtime.setMocks(
  {
    newResource: ({ type, name, inputs }) => {
      resources.push({ type, name, inputs });
      const state =
        type === "docker-build:index:Image" ? { ...inputs, ref: `${inputs["tags"][0]}@sha256:built` } : inputs;
      return { id: `${name}-id`, state };
    },
    call: ({ token, inputs }) => {
      calls.push({ token, inputs });
      if (token === "gcp:storage/getBucketObjectContent:getBucketObjectContent") {
        return { ...inputs, content: JSON.stringify(platform) };
      }
      // gsuite-sync's image is already in the registry, and clubspot-sync's isn't.
      if (token === "gcp:artifactregistry/getDockerImage:getDockerImage") {
        const name = String(inputs["imageName"]).split(":")[0];
        if (name !== "gsuite-sync") throw new Error("not found");
        return { ...inputs, selfLink: `${platform.registry}/${name}@sha256:abc` };
      }
      if (token === "gcp:secretmanager/getSecretVersionAccess:getSecretVersionAccess") {
        return { ...inputs, secretData: `${String(inputs["secret"])}-value` };
      }
      return inputs;
    },
  },
  "backend",
  "prod",
  false,
);
pulumi.runtime.setConfig("gcp:project", "test-project");
pulumi.runtime.setConfig("clubspot-sync:clubId", "club01");
pulumi.runtime.setConfig("gsuite-sync:groupOwners", "owner@example.com");
pulumi.runtime.setConfig("gsuite-sync:workspaceCustomer", "C123");

function find(type: string, name: string): Registered {
  const found = resources.find((r) => r.type === type && r.name === name);
  if (!found) throw new Error(`No ${type} named ${name}. Registered: ${resources.map((r) => r.name).join(", ")}`);
  return found;
}

function cronJob(name: string) {
  return find("kubernetes:batch/v1:CronJob", name).inputs["spec"];
}

function container(name: string) {
  return cronJob(name).jobTemplate.spec.template.spec.containers[0];
}

function env(name: string): Record<string, unknown> {
  return Object.fromEntries(
    (container(name).env ?? []).map((e: { name: string; value?: unknown }) => [e.name, e.value]),
  );
}

// The mock passes secret values through wrapped, as `{ <signature>, value }`.
function stringData(secret: string): Record<string, unknown> {
  return find("kubernetes:core/v1:Secret", secret).inputs["stringData"].value;
}

const SYNCS = ["clubspot-sync", "gsuite-sync", "calendar-import"];

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

beforeAll(async () => {
  // Imported after setMocks, since the modules read the stack name when they load.
  const { loadCluster } = await import("../src/app/cluster.ts");
  const { deployClubspotSync } = await import("../stacks/backend/clubspot-sync.ts");
  const { deployGsuiteSync } = await import("../stacks/backend/gsuite-sync.ts");
  const { deployCalendarImport } = await import("../stacks/backend/calendar-import.ts");
  const cluster = await loadCluster();
  await Promise.all([
    deployClubspotSync(cluster, "clubspot-token"),
    deployGsuiteSync(cluster, "gsuite-token"),
    deployCalendarImport(cluster, "calendar-import-token"),
  ]);
  await settle();
});

describe("The syncs on prod's cluster", () => {
  it("look up the images built from these inputs", async () => {
    const { syncImageTag } = await import("../stacks/backend/sync-image.ts");
    const looked = calls.filter((c) => c.token === "gcp:artifactregistry/getDockerImage:getDockerImage");
    expect(looked.map((c) => c.inputs["imageName"]).sort()).toEqual([
      `calendar-import:${syncImageTag}`,
      `clubspot-sync:${syncImageTag}`,
      `gsuite-sync:${syncImageTag}`,
    ]);
  });

  it("build an image the registry doesn't have, and run it by digest", async () => {
    const { syncImageTag } = await import("../stacks/backend/sync-image.ts");
    expect(find("docker-build:index:Image", "clubspot-sync").inputs).toMatchObject({
      target: "clubspot-sync",
      tags: [`${platform.registry}/clubspot-sync:${syncImageTag}`],
    });
    expect(container("clubspot-sync").image).toBe(`${platform.registry}/clubspot-sync@sha256:built`);
  });

  it("reuse an image the registry has, building none", () => {
    expect(resources.find((r) => r.type === "docker-build:index:Image" && r.name === "gsuite-sync")).toBeUndefined();
    expect(container("gsuite-sync").image).toBe(`${platform.registry}/gsuite-sync@sha256:abc`);
  });

  it("start no fakes", () => {
    expect(resources.filter((r) => r.type === "kubernetes:apps/v1:Deployment")).toEqual([]);
    expect(resources.find((r) => r.type.startsWith("gcp:sql/"))).toBeUndefined();
  });

  it("run hourly, half an hour apart, never overlapping", () => {
    expect(cronJob("clubspot-sync")).toMatchObject({ schedule: "0 * * * *", concurrencyPolicy: "Forbid" });
    expect(cronJob("gsuite-sync")).toMatchObject({ schedule: "30 * * * *", concurrencyPolicy: "Forbid" });
  });

  it("aren't suspended", () => {
    for (const sync of SYNCS) expect(cronJob(sync)).not.toHaveProperty("suspend");
  });

  it("run on regular capacity, not Spot", () => {
    for (const sync of SYNCS) expect(cronJob(sync).jobTemplate.spec.template.spec).not.toHaveProperty("nodeSelector");
  });

  it("reach Directus inside the namespace", () => {
    for (const sync of SYNCS) expect(env(sync)["DIRECTUS_URL"]).toBe("http://directus");
  });
});

describe("The syncs' alerts", () => {
  const policy = (name: string) => find("gcp:monitoring/alertPolicy:AlertPolicy", name).inputs;
  const hasPolicy = (name: string) =>
    resources.some((r) => r.type === "gcp:monitoring/alertPolicy:AlertPolicy" && r.name === name);

  it("email prod's alert channels", () => {
    for (const name of ["clubspot-sync-no-success", "gsuite-sync-no-success", "calendar-import-no-success"]) {
      expect(policy(name)).toMatchObject({ project: "test-project", notificationChannels: platform.alertChannels });
    }
  });

  it("alert on an hourly sync after three runs with no success, and not on one failed run", () => {
    for (const sync of ["clubspot-sync", "gsuite-sync"]) {
      const [condition] = policy(`${sync}-no-success`)["conditions"];
      const series = `{"logging.googleapis.com/user/prod-cronjob-succeeded", monitored_resource="k8s_cluster", cluster_name="cluster", cronjob="${sync}"}`;
      expect(condition.conditionPrometheusQueryLanguage.query).toBe(
        `max_over_time(${series}[30d]) unless max_over_time(${series}[3h30m])`,
      );
      expect(hasPolicy(`${sync}-failed`)).toBe(false);
      expect(cronJob(sync).jobTemplate.spec.backoffLimit).toBe(0);
    }
  });

  it("try calendar-import three times a night, and alert once all three fail", () => {
    expect(cronJob("calendar-import").jobTemplate.spec.backoffLimit).toBe(2);
    const filter: string = policy("calendar-import-failed")["conditions"][0].conditionMatchedLog.filter;
    expect(filter).toContain('logName="projects/test-project/logs/events"');
    expect(filter).toContain('resource.labels.cluster_name="cluster"');
    expect(filter).toContain('jsonPayload.involvedObject.namespace="prod"');
    expect(filter).toContain('jsonPayload.involvedObject.kind="Job"');
    expect(filter).toContain('jsonPayload.involvedObject.name=~"^calendar-import-"');
    expect(filter).toContain('jsonPayload.reason=("BackoffLimitExceeded" OR "DeadlineExceeded")');
    expect(policy("calendar-import-failed")["alertStrategy"].notificationRateLimit).toEqual({ period: "300s" });
  });

  it("alert on calendar-import after three nights with no success", () => {
    const query: string = policy("calendar-import-no-success")["conditions"][0].conditionPrometheusQueryLanguage.query;
    expect(query).toContain('cronjob="calendar-import"');
    expect(query).toMatch(/\[30d\]\) unless max_over_time\(.*\[3d6h\]\)$/);
  });
});

describe("calendar-import on prod's cluster", () => {
  it("runs nightly in Seattle's small hours, never overlapping", () => {
    expect(cronJob("calendar-import")).toMatchObject({
      schedule: "15 2 * * *",
      timeZone: "America/Los_Angeles",
      concurrencyPolicy: "Forbid",
    });
  });

  it("needs only Directus, and its token", () => {
    expect(env("calendar-import")).toEqual({ DIRECTUS_URL: "http://directus" });
    expect(stringData("calendar-import")).toEqual({ DIRECTUS_TOKEN: "calendar-import-token" });
  });
});

describe("clubspot-sync on prod's cluster", () => {
  it("syncs the club from Clubspot's own server", () => {
    expect(env("clubspot-sync")).toEqual({ CLUBSPOT_CLUB_ID: "club01", DIRECTUS_URL: "http://directus" });
  });

  it("reads the Clubspot login from Secret Manager, and takes its Directus token", () => {
    expect(stringData("clubspot-sync")).toEqual({
      DIRECTUS_TOKEN: "clubspot-token",
      CLUBSPOT_EMAIL: "clubspot-username-value",
      CLUBSPOT_PASSWORD: "clubspot-password-value",
    });
  });
});

describe("gsuite-sync on prod's cluster", () => {
  it("calls Google's own APIs", () => {
    expect(env("gsuite-sync")).toEqual({
      DIRECTUS_URL: "http://directus",
      GSUITE_SYNC_GROUP_OWNERS: "owner@example.com",
      GSUITE_SYNC_CUSTOMER: "C123",
    });
  });

  it("acts as gsuite-sync@ through Workload Identity", () => {
    expect(find("kubernetes:core/v1:ServiceAccount", "gsuite-sync").inputs["metadata"].annotations).toEqual({
      "iam.gke.io/gcp-service-account": "gsuite-sync@test-project.iam.gserviceaccount.com",
    });
    expect(find("kubernetes:core/v1:ServiceAccount", "clubspot-sync").inputs["metadata"].annotations).toBeUndefined();
  });

  it("takes its Directus token", () => {
    expect(stringData("gsuite-sync")).toEqual({ DIRECTUS_TOKEN: "gsuite-token" });
  });

  it("ask for at least what Autopilot gives a pod it won't evict", () => {
    expect(requestsAutopilotRaises(resources)).toEqual([]);
  });
});
