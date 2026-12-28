import * as gcp from "@pulumi/gcp";
import { enableService } from "../../src/services.ts";
import { alertChannels } from "./alert-channels.ts";
import { addressFailure } from "./website-addresses-log.ts";

// Alerts when an address the public website is known by stops working. Prod's Directus keeps the list and checks it
// after each publish (stacks/backend/website-addresses.cjs).

const monitoringApi = enableService("monitoring.googleapis.com");
const loggingApi = enableService("logging.googleapis.com");

export const websiteAddressesAlert = new gcp.monitoring.AlertPolicy(
  "website-addresses-broken",
  {
    displayName: "A website address stopped working",
    combiner: "OR",
    conditions: [
      {
        displayName: "A known address is broken after a publish",
        conditionMatchedLog: {
          filter: `resource.type="k8s_container"
resource.labels.namespace_name="prod"
resource.labels.container_name="directus"
textPayload=~"${addressFailure}"`,
          labelExtractors: { problem: 'REGEXP_EXTRACT(textPayload, "website-addresses: (.*)")' },
        },
      },
    ],
    // A log-match condition requires a notification rate limit.
    alertStrategy: { notificationRateLimit: { period: "300s" }, autoClose: "1800s" },
    documentation: {
      mimeType: "text/markdown",
      content:
        "${log.extracted_label.problem}\n\nPeople may still have these addresses, from a search, a bookmark or a flyer. Bring the page back, or redirect its address in cyc-seattle/csc-website's `firebase.json`. If it's fine for one not to work, set **Archived** on its row in Directus, under Website, Addresses. This repeats after each publish until then ([docs/website.md](https://cyc-seattle.github.io/platform/website/#known-addresses)).",
    },
    notificationChannels: alertChannels.map((channel) => channel.name),
  },
  { dependsOn: [monitoringApi, loggingApi] },
);
