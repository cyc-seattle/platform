import * as gcp from "@pulumi/gcp";
import { projectId } from "../../src/config.ts";
import { enableService } from "../../src/services.ts";
import { alertChannels } from "./alert-channels.ts";
import { websiteLogging, websiteSiteName } from "./website.ts";

// Errors the public website answers, from Hosting's request log (#211). The uptime check sees the site
// down, not an old Wix address that now 404s.

const monitoringApi = enableService("monitoring.googleapis.com");
const loggingApi = enableService("logging.googleapis.com");

const siteRequests = `logName="projects/${projectId}/logs/firebasehosting.googleapis.com%2Fwebrequests"
resource.type="firebase_domain"
resource.labels.site_name="${websiteSiteName}"`;

export const websiteErrors = new gcp.logging.Metric(
  "website-errors",
  {
    name: "website-errors",
    description: "Requests to the public website it answered with a status of 400 or more.",
    filter: `${siteRequests}
httpRequest.status>=400`,
    metricDescriptor: {
      metricKind: "DELTA",
      valueType: "INT64",
      labels: [
        { key: "path", valueType: "STRING", description: "The request's path, without its query" },
        { key: "status", valueType: "INT64", description: "The response's status" },
      ],
    },
    labelExtractors: {
      path: 'REGEXP_EXTRACT(httpRequest.requestUrl, "^https?://[^/]+([^?#]*)")',
      status: "EXTRACT(httpRequest.status)",
    },
  },
  { dependsOn: [loggingApi, websiteLogging] },
);

export const websiteNotFound = new gcp.logging.SavedQuery(
  "website-not-found",
  {
    name: "website-not-found",
    displayName: "Website: addresses that aren't found",
    description:
      "Every request the public website answered with a 404, by address. The Wix move's missing redirects show here.",
    parent: `projects/${projectId}`,
    location: "global",
    visibility: "SHARED",
    loggingQuery: {
      filter: `${siteRequests}
httpRequest.status=404`,
      summaryFields: [{ field: "httpRequest.requestUrl" }, { field: "httpRequest.referer" }],
    },
  },
  { dependsOn: [loggingApi, websiteLogging] },
);

export const websiteErrorsAlert = new gcp.monitoring.AlertPolicy(
  "website-errors",
  {
    displayName: "The website is answering errors",
    combiner: "OR",
    conditions: [
      {
        displayName: "More than 10 errors at one address in an hour",
        conditionThreshold: {
          filter: websiteErrors.name.apply(
            (name) => `metric.type="logging.googleapis.com/user/${name}" AND resource.type="firebase_domain"`,
          ),
          aggregations: [
            {
              alignmentPeriod: "3600s",
              perSeriesAligner: "ALIGN_DELTA",
              crossSeriesReducer: "REDUCE_SUM",
              groupByFields: ["metric.label.path"],
            },
          ],
          comparison: "COMPARISON_GT",
          thresholdValue: 10,
          duration: "0s",
          trigger: { count: 1 },
        },
      },
    ],
    alertStrategy: { autoClose: "86400s" },
    documentation: {
      mimeType: "text/markdown",
      content:
        "One of the public website's addresses answered more than 10 errors in an hour. The incident names it. A 404 at an old Wix address needs a redirect in cyc-seattle/csc-website's `firebase.json`. The Logs Explorer's saved query \"Website: addresses that aren't found\" lists the rest ([docs/website.md](https://cyc-seattle.github.io/platform/website/#errors)).",
    },
    notificationChannels: alertChannels.map((channel) => channel.name),
  },
  { dependsOn: monitoringApi },
);
