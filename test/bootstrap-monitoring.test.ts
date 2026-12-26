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
const member = `serviceAccount:${email("website-monitor")}`;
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
  // The module builds its resources on import, so it loads only after the mocks are set.
  await import("../stacks/bootstrap/monitoring.ts");
  await new Promise((r) => setImmediate(r));
});

describe("website-monitor", () => {
  const roles = () =>
    created
      .filter((r) => r.type === "gcp:projects/iAMMember:IAMMember" && r.inputs.member === member)
      .map((r) => r.inputs.role)
      .sort();

  it("holds only the log view accessor and the monitoring viewer", () => {
    expect(roles()).toEqual(["roles/logging.viewAccessor", "roles/monitoring.viewer"]);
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

it("the website's failed requests and browser errors are kept for a year, and no other request", () => {
  const bucket = created.find((r) => r.type === "gcp:logging/projectBucketConfig:ProjectBucketConfig")!;
  expect(bucket.inputs).toMatchObject({ bucketId: "website-problems", retentionDays: 365 });
  const sink = created.find((r) => r.type === "gcp:logging/projectSink:ProjectSink")!;
  expect(sink.inputs.filter).toContain('resource.labels.site_name="csc-website"');
  expect(sink.inputs.filter).toContain(
    '(httpRequest.status>=400 OR httpRequest.requestUrl=~"^https?://[^/]+/client-error[.]txt[?]")',
  );
});
