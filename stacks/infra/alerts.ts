import * as pulumi from "@pulumi/pulumi";
import * as gcp from "@pulumi/gcp";
import { projectId } from "../../src/config.ts";
import { enableService } from "../../src/services.ts";
import { cronJobSuccessMetric } from "../../src/scheduled-job.ts";
import { cluster } from "./cluster.ts";
import { prodNamespace } from "./prod.ts";

// Counts prod's successful Jobs, from the Kubernetes events GKE writes to Cloud Logging (#205). Each
// ScheduledJob alerts on its own CronJob's count (#418).

const loggingApi = enableService("logging.googleapis.com");

// GKE logs an event about anything but a pod or a node against the cluster resource.
const prodEvents = cluster.name.apply(
  (name) => `logName="projects/${projectId}/logs/events"
resource.type="k8s_cluster"
resource.labels.cluster_name="${name}"`,
);
const namespaceEvents = prodNamespace.metadata.name.apply(
  (namespace) => `jsonPayload.involvedObject.namespace="${namespace}"`,
);

// The CronJob controller logs this event on the CronJob, naming it, for each Job it sees finish.
export const cronJobSuccesses = new gcp.logging.Metric(
  "cronjob-succeeded",
  {
    name: cronJobSuccessMetric("prod"),
    description: "Successful Jobs of each CronJob in prod.",
    filter: pulumi.interpolate`${prodEvents}
${namespaceEvents}
jsonPayload.involvedObject.kind="CronJob"
jsonPayload.reason="SawCompletedJob"
jsonPayload.message=~": Complete$"`,
    metricDescriptor: {
      metricKind: "DELTA",
      valueType: "INT64",
      labels: [{ key: "cronjob", valueType: "STRING", description: "The CronJob's name" }],
    },
    labelExtractors: { cronjob: "EXTRACT(jsonPayload.involvedObject.name)" },
  },
  { dependsOn: loggingApi },
);
