import type * as pulumi from "@pulumi/pulumi";
import { ScheduledJob } from "../../src/index.ts";
import { appSecret, type Cluster, deployedImage } from "../../src/app/cluster.ts";
import { syncImageTag } from "./sync-image.ts";

// calendar-import on the cluster (cyc-seattle/platform#124): a twice-daily CronJob that imports each calendar's
// iCal feed into its events, through Directus inside the namespace.

/** The CronJob, its Secret and image. */
export async function deployCalendarImport(cluster: Cluster, directusToken: pulumi.Input<string>): Promise<void> {
  const { platform, provider } = cluster;

  const secret = appSecret(cluster, "calendar-import", { DIRECTUS_TOKEN: directusToken });

  const image = await deployedImage(cluster, "calendar-import", {
    context: "../..",
    target: "calendar-import",
    tag: syncImageTag,
  });

  new ScheduledJob("calendar-import", {
    platform,
    provider,
    image,
    // Twice a day, clear of the hourly syncs, so the morning's pages have the night's changes. One
    // missed run leaves a 24-hour gap, which the 23.5-hour alert catches (#418). 3:15 exists on the
    // night the clocks spring forward, when 2:15 doesn't.
    schedule: "15 3,15 * * *",
    // A failed run tries twice more, and alerts once all three fail.
    backoffLimit: 2,
    alerts: { noSuccessForSeconds: 84600, onFailure: true },
    requests: { cpu: "250m", memory: "512Mi" },
    env: [{ name: "DIRECTUS_URL", value: "http://directus" }],
    envFrom: [{ secretRef: { name: secret.metadata.name, optional: false } }],
  });
}
