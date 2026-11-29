import type * as pulumi from "@pulumi/pulumi";
import { ScheduledJob } from "../../src/index.ts";
import { appSecret, type Cluster, deployedImage } from "../../src/app/cluster.ts";
import { syncImageTag } from "./sync-image.ts";

// calendar-import on the cluster (cyc-seattle/platform#124): a nightly CronJob that imports each calendar's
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
    // At 2:15 in Seattle, clear of the hourly syncs, so the morning's pages have the night's changes.
    schedule: "15 2 * * *",
    // Nightly: a failed run tries twice more, and alerts once all three fail. Three nights with no
    // success alert too, for a CronJob that stops running (#418).
    backoffLimit: 2,
    alerts: { noSuccessFor: "3d6h", onFailure: true },
    requests: { cpu: "250m", memory: "512Mi" },
    env: [{ name: "DIRECTUS_URL", value: "http://directus" }],
    envFrom: [{ secretRef: { name: secret.metadata.name, optional: false } }],
  });
}
