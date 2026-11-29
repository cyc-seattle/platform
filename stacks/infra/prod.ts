import * as gcp from "@pulumi/gcp";
import { location, projectId } from "../../src/config.ts";
import { cluster, clusterEndpoint, provider } from "./cluster.ts";
import { EnvironmentNamespace } from "./environment.ts";
import { address, gateway, prodDomain } from "./gateway.ts";
import { writePlatformOutputs } from "./outputs.ts";
import { artifactRepositoryUrl } from "./artifact-repository.ts";
import { postgres } from "./database.ts";
import { directusFiles } from "./directus-files.ts";
import { alertChannels } from "./alert-channels.ts";

// Fits Authentik's server and worker, Directus, the portal, and the two syncs, with room for a
// rolling update (#231). deploy-runner deploys it through its project-wide container.admin.
export const prodNamespace = new EnvironmentNamespace(
  "prod",
  {
    quota: { cpu: "3", memory: "8Gi", pods: 20 },
    defaultRequests: { cpu: "250m", memory: "512Mi" },
    maxRequests: { cpu: "2", memory: "4Gi" },
  },
  { provider },
);

directusFiles("prod", prodNamespace.metadata.name);

export const prodOutputs = writePlatformOutputs("prod", {
  project: projectId,
  projectNumber: gcp.organizations.getProjectOutput({ projectId }).number,
  region: location,
  cluster: cluster.name,
  clusterEndpoint,
  namespace: prodNamespace.metadata.name,
  gateway: { name: gateway.metadata.name, namespace: gateway.metadata.namespace },
  domain: prodDomain,
  sqlConnectionName: postgres.connectionName,
  sqlHost: postgres.privateIpAddress,
  gatewayAddress: address.address,
  registry: artifactRepositoryUrl,
  alertChannels: alertChannels.map((channel) => channel.name),
});
