import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";
import { enableService } from "../../src/services.ts";
import { externalRecords } from "./external-records.ts";

const config = new pulumi.Config();

//   externalDomain — public-facing website
//   internalDomain — admin, staff, and volunteer portals
//   shortDomain    — link shortener
export const externalDomain = config.require("externalDomain");
export const internalDomain = config.require("internalDomain");
export const shortDomain = config.require("shortDomain");

/** Domains whose registrar redirects visitors to the website. Their DNS isn't here. */
export const redirectDomains = config.getObject<string[]>("redirectDomains") ?? [];

const dnsApi = enableService("dns.googleapis.com");

/**
 * A public Cloud DNS managed zone for a domain. Creating the zone is **inert**: nothing resolves
 * through it until the domain's registrar delegates to this zone's name servers. The apps add their
 * own records.
 */
export class ManagedZone extends gcp.dns.ManagedZone {
  constructor(name: string, domain: pulumi.Input<string>, opts?: pulumi.CustomResourceOptions) {
    super(
      name,
      {
        // Cloud DNS requires the fully-qualified name with a trailing dot.
        dnsName: pulumi.interpolate`${domain}.`,
        description: pulumi.interpolate`DNS zone for ${domain}`,
        visibility: "public",
      },
      { dependsOn: dnsApi, ...opts },
    );
  }
}

export const externalZone = new ManagedZone("external", externalDomain);
export const internalZone = new ManagedZone("internal", internalDomain);
export const shortZone = new ManagedZone("short", shortDomain);

for (const record of externalRecords) {
  new gcp.dns.RecordSet(`external-${record.name || "apex"}-${record.type.toLowerCase()}`, {
    managedZone: externalZone.name,
    name: record.name ? `${record.name}.${externalDomain}.` : `${externalDomain}.`,
    type: record.type,
    ttl: record.ttl,
    rrdatas: record.rrdatas,
  });
}
