import * as gcp from "@pulumi/gcp";
import * as pulumi from "@pulumi/pulumi";
import { projectId } from "../../src/config.ts";
import { ServiceAccount } from "../../src/service-account.ts";
import { enableService } from "../../src/services.ts";
import { websiteSiteId } from "./website.ts";

// What Sail Team's Monitoring page reads (docs/website.md#the-monitoring-page). Directus's `monitoring` extension reads
// it as this account, which can read the website's failed requests, uptime, and Google Analytics, and nothing else. It's
// here, not in infra, because deploy-runner may grant no roles and make no log sinks.

const loggingApi = enableService("logging.googleapis.com");
enableService("analyticsdata.googleapis.com");
enableService("analyticsadmin.googleapis.com");

export const websiteMonitor = new ServiceAccount(
  "website-monitor",
  "Reads the website's errors, uptime and visits for Sail Team's Monitoring page.",
);

// Directus's pod acts as it. The pod's service account isn't annotated with it, since Directus signs in to Cloud Storage
// as itself, so the extension asks for a token for this account instead.
new gcp.serviceaccount.IAMMember(
  "website-monitor-directus",
  {
    serviceAccountId: websiteMonitor.name,
    role: "roles/iam.workloadIdentityUser",
    member: `serviceAccount:${projectId}.svc.id.goog[prod/directus]`,
  },
  // An IAM member is read-modify-write against one shared policy (#153).
  { deleteBeforeReplace: true },
);

/** The log bucket's ID, which `stacks/backend/extensions.ts` names too. */
const bucketId = "website-problems";

/** The log view that reads the whole bucket. */
export const websiteProblemsView = `projects/${projectId}/locations/global/buckets/${bucketId}/views/_AllLogs`;

// Only failed requests and browser error reports, since each entry holds a visitor's IP address. `_Default` keeps
// every request for 30 days.
const problems = new gcp.logging.ProjectBucketConfig(
  "website-problems",
  {
    project: projectId,
    location: "global",
    bucketId,
    retentionDays: 365,
    description: "The public website's failed requests and browser error reports, for a year.",
  },
  { dependsOn: loggingApi },
);

// A sink to a bucket in its own project needs no writer identity.
new gcp.logging.ProjectSink("website-problems", {
  name: "website-problems",
  description: "Copies the public website's failed requests and browser error reports to their own bucket.",
  destination: pulumi.interpolate`logging.googleapis.com/${problems.id}`,
  filter: `logName="projects/${projectId}/logs/firebasehosting.googleapis.com%2Fwebrequests"
resource.type="firebase_domain"
resource.labels.site_name="${websiteSiteId}"
(httpRequest.status>=400 OR httpRequest.requestUrl=~"^https?://[^/]+/client-error[.]txt[?]")`,
  uniqueWriterIdentity: true,
});

new gcp.projects.IAMMember(
  "website-monitor-logging.viewAccessor",
  {
    project: projectId,
    role: "roles/logging.viewAccessor",
    member: websiteMonitor.member,
    // Without it, the role reads every log view in the project.
    condition: {
      title: "Only the website's problems",
      expression: `resource.name == "${websiteProblemsView}"`,
    },
  },
  { deleteBeforeReplace: true },
);

// Uptime results. Monitoring has no narrower grant than the project's metrics, which hold no one's data.
new gcp.projects.IAMMember(
  "website-monitor-monitoring.viewer",
  { project: projectId, role: "roles/monitoring.viewer", member: websiteMonitor.member },
  { deleteBeforeReplace: true },
);
