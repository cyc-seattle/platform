import * as gcp from "@pulumi/gcp";
import { projectId } from "../../src/config.ts";
import { HostingCloudLogging } from "./hosting-logging.ts";

// The public website's Firebase Hosting site (#150). The bootstrap stack adds Firebase to the project
// and gives csc-website's workflows this site's ID, so apply it first. Its custom domains go here too,
// beside the zone that holds their records.
export const websiteSiteName = "csc-website";

export const websiteSite = new gcp.firebase.HostingSite(
  "website",
  { project: projectId, siteId: websiteSiteName },
  // Deleting it takes the live site down.
  { protect: true },
);

// What the website-errors metric and alert read (#211).
export const websiteLogging = new HostingCloudLogging(
  "website-logging",
  { project: projectId, site: websiteSiteName },
  { dependsOn: websiteSite },
);
