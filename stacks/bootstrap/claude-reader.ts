import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";
import { projectId } from "../../src/config.ts";
import { ServiceAccount } from "../../src/service-account.ts";
import { websiteProblemsView } from "./monitoring.ts";

// What Claude's cloud sessions read to debug prod (docs/manual-setup.md#17-claudes-read-only-access). It can read
// every service's logs, visitors' IP addresses included, and the state of metrics, certificates, DNS and Hosting. It
// can change nothing, and can't read secrets, Pulumi state, or the audit logs of who read what data. The
// sessions run outside Google Cloud and GitHub, so they need a key.

export const claudeReader = new ServiceAccount("claude-reader", "Reads prod's logs and status, for Claude to debug.");

for (const role of [
  "roles/logging.viewer",
  "roles/monitoring.viewer",
  "roles/certificatemanager.viewer",
  "roles/dns.reader",
  "roles/firebasehosting.viewer",
]) {
  new gcp.projects.IAMMember(
    `claude-reader-${role.replace("roles/", "")}`,
    { project: projectId, role, member: claudeReader.member },
    // An IAM member is read-modify-write against one shared policy (#153).
    { deleteBeforeReplace: true },
  );
}

// logging.viewer reads the default buckets, not the website's own year-long one.
new gcp.projects.IAMMember(
  "claude-reader-logging.viewAccessor",
  {
    project: projectId,
    role: "roles/logging.viewAccessor",
    member: claudeReader.member,
    // Without it, the role also reads the data access audit logs.
    condition: {
      title: "Only the website's problems",
      expression: `resource.name == "${websiteProblemsView}"`,
    },
  },
  { deleteBeforeReplace: true },
);

// Secret Manager holds the key only so a person can copy it into the environment's settings. To rotate it, replace it
// here and copy it again.
const key = new gcp.serviceaccount.Key("claude-reader", { serviceAccountId: claudeReader.name });
const keySecret = new gcp.secretmanager.Secret("claude-reader-key", {
  secretId: "claude-reader-key",
  replication: { auto: {} },
});
new gcp.secretmanager.SecretVersion("claude-reader-key", {
  secret: keySecret.id,
  // Google returns the JSON key in base64.
  secretData: pulumi.secret(key.privateKey.apply((encoded) => Buffer.from(encoded, "base64").toString("utf8"))),
});
