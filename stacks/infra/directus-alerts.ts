import * as gcp from "@pulumi/gcp";
import { enableService } from "../../src/services.ts";
import { alertChannels } from "./alert-channels.ts";

// Alerts when prod's Directus turns requests away (#426). Directus's pressure limiter answers 503 before
// its request log, and "no healthy upstream" never reaches the pod, so only the load balancer's log
// shows either. The 5-minute uptime check misses an outage that short.

const monitoringApi = enableService("monitoring.googleapis.com");
const loggingApi = enableService("logging.googleapis.com");

export const directusUnavailable = new gcp.logging.Metric(
  "directus-503",
  {
    name: "prod-directus-503",
    description: "Requests to prod's Directus the load balancer answered with a 503.",
    // GKE names the backend service <prefix>-<namespace>-<service>-<port>-<suffix>.
    filter: `resource.type="http_load_balancer"
resource.labels.backend_service_name=~"-prod-directus-80-"
httpRequest.status=503`,
    metricDescriptor: {
      metricKind: "DELTA",
      valueType: "INT64",
      labels: [
        {
          key: "status_details",
          valueType: "STRING",
          description:
            "response_sent_by_backend is Directus's pressure limiter; failed_to_pick_backend is no ready pod",
        },
      ],
    },
    labelExtractors: { status_details: "EXTRACT(jsonPayload.statusDetails)" },
  },
  { dependsOn: loggingApi },
);

export const directusUnavailableAlert = new gcp.monitoring.AlertPolicy(
  "directus-unavailable",
  {
    displayName: "Prod's Directus is turning requests away",
    combiner: "OR",
    conditions: [
      {
        displayName: "More than 5 503s in 5 minutes",
        conditionThreshold: {
          // Monitoring requires a resource type; Cloud Logging writes a load balancer's log metric against this one.
          filter: directusUnavailable.name.apply(
            (name) => `metric.type="logging.googleapis.com/user/${name}" AND resource.type="l7_lb_rule"`,
          ),
          aggregations: [
            { alignmentPeriod: "300s", perSeriesAligner: "ALIGN_DELTA", crossSeriesReducer: "REDUCE_SUM" },
          ],
          comparison: "COMPARISON_GT",
          thresholdValue: 5,
          duration: "0s",
          trigger: { count: 1 },
        },
      },
    ],
    alertStrategy: { autoClose: "1800s" },
    documentation: {
      mimeType: "text/markdown",
      content:
        "The load balancer answered more than 5 requests to Directus with a 503 in 5 minutes. The metric's `status_details` label tells the limiter from a pod out of service. `kubectl -n prod logs deploy/directus` and `kubectl -n prod get events` show what Directus was doing (cyc-seattle/platform#426).",
    },
    notificationChannels: alertChannels.map((channel) => channel.name),
  },
  { dependsOn: monitoringApi },
);
