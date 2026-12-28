import * as pulumi from "@pulumi/pulumi";
import { clusterNatAddress, network, subnet } from "./network.ts";
import { postgres } from "./database.ts";
import { externalZone, internalDomain, internalZone, shortZone } from "./dns.ts";
import { artifactRepository, artifactRepositoryUrl } from "./artifact-repository.ts";
import { cluster, clusterEndpoint } from "./cluster.ts";
import { address } from "./gateway.ts";
import { prodOutputs } from "./prod.ts";
import { websiteApexDomain, websiteSite, websiteWwwDomain } from "./website.ts";
import "./alerts.ts";
import "./backups.ts";
import "./directus-alerts.ts";
import "./uptime.ts";
import "./website-addresses.ts";
import "./website-errors.ts";
import "./website-publish.ts";
import "./logs.ts";
import { sesSetup } from "./ses.ts";
import { enableService } from "../../src/services.ts";

// Every app's secrets need it. isthmia's retired `infrastructure` stack enabled it before.
enableService("secretmanager.googleapis.com");
// FreeScout reads the shared inbox over IMAP with an OAuth client in this project (docs/manual-setup.md §11).
enableService("gmail.googleapis.com");

// What the app stacks read through a StackReference.
export const networkId = network.id;
export const subnetId = subnet.id;
export const postgresInstanceName = postgres.name;
export const postgresPrivateIp = postgres.privateIpAddress;
export const postgresConnectionName = postgres.connectionName;
export const internalZoneName = internalZone.name;
export { internalDomain };
export const artifactRepositoryProject = artifactRepository.project;
export const artifactRepositoryLocation = artifactRepository.location;
export const artifactRepositoryName = artifactRepository.name;
export { artifactRepositoryUrl };

export const clusterName = cluster.name;
export { clusterEndpoint };
export const gatewayAddress = address.address;
export const prodPlatformOutputs = pulumi.interpolate`gs://${prodOutputs.bucket}/${prodOutputs.name}`;

// csc-website's Firebase Hosting site.
export const websiteSiteId = websiteSite.siteId;
export const websiteDefaultUrl = websiteSite.defaultUrl;

// For the cutover from Wix, a manual step: what each custom domain's DNS needs, and whether Hosting
// serves it yet (docs/manual-setup.md).
export const websiteDnsUpdates = [websiteApexDomain, websiteWwwDomain].map((d) => ({
  domain: d.customDomain,
  ownershipState: d.ownershipState,
  hostState: d.hostState,
  requiredDnsUpdates: d.requiredDnsUpdates,
  certs: d.certs,
  issues: d.issues,
}));

// For the Workspace SMTP relay's allowlist, a manual step.
export const natAddress = clusterNatAddress.address;

// SES's identity and its bounce and complaint topic, once CSC's AWS account exists.
export const sesIdentityArn = sesSetup?.identityArn;
export const sesFeedbackTopicArn = sesSetup?.feedbackTopicArn;

// For the registrar delegation, a manual step.
export const nameServers = {
  external: externalZone.nameServers,
  internal: internalZone.nameServers,
  short: shortZone.nameServers,
};
