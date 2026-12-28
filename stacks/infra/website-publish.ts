import * as gcp from "@pulumi/gcp";
import { enableService } from "../../src/services.ts";
import { alertChannels } from "./alert-channels.ts";
import { publishFailure } from "./website-publish-log.ts";

// Alerts when the public website's content doesn't publish. Prod's Directus starts csc-website's publish workflow and
// watches how each run ends (stacks/backend/website-publish.cjs). GitHub emails a failure only to whoever started the
// run, which for an edit is a GitHub App.

const monitoringApi = enableService("monitoring.googleapis.com");
const loggingApi = enableService("logging.googleapis.com");

export const websitePublishAlert = new gcp.monitoring.AlertPolicy(
  "website-publish-failed",
  {
    displayName: "The website didn't publish",
    combiner: "OR",
    conditions: [
      {
        displayName: "A publish failed, is stuck, or couldn't start",
        conditionMatchedLog: {
          filter: `resource.type="k8s_container"
resource.labels.namespace_name="prod"
resource.labels.container_name="directus"
textPayload=~"${publishFailure}"`,
          labelExtractors: { problem: 'REGEXP_EXTRACT(textPayload, "website-publish: (.*)")' },
        },
      },
    ],
    // A log-match condition requires a notification rate limit.
    alertStrategy: { notificationRateLimit: { period: "300s" }, autoClose: "1800s" },
    documentation: {
      mimeType: "text/markdown",
      content:
        "${log.extracted_label.problem}\n\n[The publish workflow's runs](https://github.com/cyc-seattle/csc-website/actions/workflows/publish.yml) show what went wrong. If the run ends with a list of broken addresses, the latest edits are live and those addresses need fixing. Otherwise the live site still shows its last good version, without the latest edits. To publish again, run `gh workflow run publish.yml -R cyc-seattle/csc-website`, or wait for the nightly run ([docs/website.md](https://cyc-seattle.github.io/platform/website/#publishing)).",
    },
    notificationChannels: alertChannels.map((channel) => channel.name),
  },
  { dependsOn: [monitoringApi, loggingApi] },
);
