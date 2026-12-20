import * as gcp from "@pulumi/gcp";
import { projectId } from "../../src/config.ts";
import { externalDomain } from "./dns.ts";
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

// The site's custom domains (#211). Adding one changes no DNS record, so the domain keeps serving Wix
// until `external-records.ts` points it here. Hosting lists the records it wants in each domain's
// `requiredDnsUpdates` and its certificate's ACME challenge in `certs`, which the stack outputs as
// `websiteDnsUpdates` (docs/manual-setup.md, "Move the website off Wix"). Hosting deletes a domain that
// it hasn't seen ownership records for within 30 days, and a refreshed apply adds it again.
const customDomain = (name: string, domain: string, redirectTarget?: string) =>
  new gcp.firebase.HostingCustomDomain(
    name,
    {
      project: projectId,
      siteId: websiteSiteName,
      customDomain: domain,
      redirectTarget,
      // Its records aren't in place until the cutover, so don't hold the apply waiting for them.
      waitDnsVerification: false,
    },
    // Deleting one takes the domain off the site and its certificate with it.
    { dependsOn: websiteSite, protect: true },
  );

export const websiteApexDomain = customDomain("website-apex", externalDomain);
// `www` answers with a 301 to the bare domain, which the site's canonical URLs and sitemap use.
export const websiteWwwDomain = customDomain("website-www", `www.${externalDomain}`, externalDomain);

// What the website-errors metric and alert read (#211).
export const websiteLogging = new HostingCloudLogging(
  "website-logging",
  { project: projectId, site: websiteSiteName },
  { dependsOn: websiteSite },
);
