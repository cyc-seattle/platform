import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";
import { getStringList } from "../../src/config.ts";
import { enableService } from "../../src/services.ts";

const monitoringApi = enableService("monitoring.googleapis.com");

// Set as a secret in stack config: the repo and its Actions logs, which show previews, are public, so
// no address goes into a resource name, a display name, or plain config (#20).
export const alertChannels = getStringList("alertEmails").map(
  (email, i) =>
    new gcp.monitoring.NotificationChannel(
      `alerts-${i}`,
      { displayName: `Prod alerts ${i + 1}`, type: "email", labels: { email_address: pulumi.secret(email) } },
      { dependsOn: monitoringApi },
    ),
);
