import * as pulumi from "@pulumi/pulumi";
import { beforeAll, describe, expect, it } from "vitest";

interface Created {
  type: string;
  name: string;
  inputs: any;
}

const created: Created[] = [];
const byName = (name: string) => created.find((r) => r.name === name)!;

const email = (accountId: string) => `${accountId}@example-project.iam.gserviceaccount.com`;
/** The project roles an account holds. */
const roles = (account: string) =>
  created
    .filter((r) => r.type === "gcp:projects/iAMMember:IAMMember")
    .filter((r) => r.inputs.member === `serviceAccount:${email(account)}`)
    .map((r) => r.inputs.role)
    .sort();
const poolName = "projects/123/locations/global/workloadIdentityPools/github";
const providerName = `${poolName}/providers/github`;
const orgId = "4242";

beforeAll(async () => {
  await pulumi.runtime.setMocks(
    {
      newResource: (args) => {
        created.push({ type: args.type, name: args.name, inputs: args.inputs });
        let state = args.inputs;
        switch (args.type) {
          case "gcp:serviceaccount/account:Account":
            state = {
              ...args.inputs,
              email: email(args.inputs.accountId),
              name: `projects/example-project/serviceAccounts/${email(args.inputs.accountId)}`,
              member: `serviceAccount:${email(args.inputs.accountId)}`,
            };
            break;
          case "gcp:serviceaccount/key:Key":
            state = { ...args.inputs, privateKey: Buffer.from('{"type":"service_account"}').toString("base64") };
            break;
          case "gcp:iam/workloadIdentityPool:WorkloadIdentityPool":
            state = { ...args.inputs, name: poolName };
            break;
          case "gcp:iam/workloadIdentityPoolProvider:WorkloadIdentityPoolProvider":
            state = { ...args.inputs, name: providerName };
            break;
          case "github:index/repository:Repository":
            state = { ...args.inputs, repoId: 1717 };
            break;
          case "github:index/team:Team":
            return { id: "77", state: args.inputs };
        }
        return { id: `${args.name}_id`, state };
      },
      call: (args) =>
        args.token === "gcp:organizations/getProject:getProject"
          ? { ...args.inputs, number: "123456789" }
          : args.inputs,
    },
    "bootstrap",
  );
  pulumi.runtime.setConfig("gcp:project", "example-project");
  pulumi.runtime.setConfig("gcp:region", "us-west1");
  pulumi.runtime.setConfig("github:owner", "cyc-seattle");
  pulumi.runtime.setConfig("bootstrap:githubOrgId", orgId);
  // The modules build their resources on import, so they load only after the mocks are set.
  await import("../stacks/bootstrap/claude-reader.ts");
  await new Promise((r) => setImmediate(r));
});

describe("website-monitor", () => {
  it("holds only the log view accessor and the monitoring viewer", () => {
    expect(roles("website-monitor")).toEqual(["roles/logging.viewAccessor", "roles/monitoring.viewer"]);
  });

  it("reads only the website's problems, not every log in the project", () => {
    expect(byName("website-monitor-logging.viewAccessor").inputs.condition.expression).toBe(
      'resource.name == "projects/example-project/locations/global/buckets/website-problems/views/_AllLogs"',
    );
  });

  it("is used only by prod's Directus", () => {
    expect(byName("website-monitor-directus").inputs).toMatchObject({
      role: "roles/iam.workloadIdentityUser",
      member: "serviceAccount:example-project.svc.id.goog[prod/directus]",
    });
  });
});

describe("claude-reader", () => {
  it("holds only roles that read logs and status", () => {
    expect(roles("claude-reader")).toEqual([
      "roles/certificatemanager.viewer",
      "roles/dns.reader",
      "roles/firebasehosting.viewer",
      "roles/logging.viewAccessor",
      "roles/logging.viewer",
      "roles/monitoring.viewer",
    ]);
  });

  it("reads the website's problems view and no other, so no data access audit logs", () => {
    expect(byName("claude-reader-logging.viewAccessor").inputs.condition.expression).toBe(
      'resource.name == "projects/example-project/locations/global/buckets/website-problems/views/_AllLogs"',
    );
  });

  it("has one key, which Secret Manager holds decoded and marked secret", () => {
    const keys = created.filter((r) => r.type === "gcp:serviceaccount/key:Key");
    expect(keys.map((k) => k.inputs.serviceAccountId)).toEqual([
      `projects/example-project/serviceAccounts/${email("claude-reader")}`,
    ]);
    const version = created.find((r) => r.type === "gcp:secretmanager/secretVersion:SecretVersion")!;
    // Pulumi passes a secret to the provider wrapped in this marker.
    expect(JSON.stringify(version.inputs.secretData)).toContain("4dabf18193072939515e22adb298388d");
    expect(version.inputs.secretData.value).toBe('{"type":"service_account"}');
  });

  it("is acted as by nothing", () => {
    expect(
      created.filter(
        (r) => r.type.startsWith("gcp:serviceaccount/iAM") && r.inputs.serviceAccountId?.includes("claude-reader"),
      ),
    ).toEqual([]);
  });
});

it("the website's failed requests and browser errors are kept for a year, and no other request", () => {
  const bucket = created.find((r) => r.type === "gcp:logging/projectBucketConfig:ProjectBucketConfig")!;
  expect(bucket.inputs).toMatchObject({ bucketId: "website-problems", retentionDays: 365 });
  const sink = created.find((r) => r.type === "gcp:logging/projectSink:ProjectSink")!;
  expect(sink.inputs.filter).toContain('resource.labels.site_name="csc-website"');
  expect(sink.inputs.filter).toContain(
    '(httpRequest.status>=400 OR httpRequest.requestUrl=~"^https?://[^/]+/client-error[.]txt[?]")',
  );
});
