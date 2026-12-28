import * as gcp from "@pulumi/gcp";
import { projectId } from "../../src/config.ts";
import { enableService } from "../../src/services.ts";
import { BOTS } from "../backend/monitoring.cjs";
import { alertChannels } from "./alert-channels.ts";
import { checkBot } from "./website-addresses-log.ts";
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
    description: "Requests to the public website it answered with a status of 400 or more, leaving out our own checks.",
    filter: `${siteRequests}
httpRequest.status>=400
NOT httpRequest.userAgent:"${checkBot}"`,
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

// Errors in visitors' browsers. Each page's `src/scripts/errors.js`, in cyc-seattle/csc-website, reports one by requesting
// this file with the error in its query, so Hosting's log holds it. Hosting answers 200, so `website-errors` never counts it.
// Reports from bots don't count, nor do two other kinds: a file that didn't load, which a page someone still has open may
// report, and a page that wasn't found, which the Monitoring page lists.
const browserErrorRequests = `${siteRequests}
httpRequest.requestUrl=~"^https?://[^/]+/client-error[.]txt[?]"
httpRequest.requestUrl=~"[?&]kind=(script|blocked)(&|$)"
NOT httpRequest.userAgent=~"${BOTS}"`;

export const websiteBrowserErrors = new gcp.logging.Metric(
  "website-browser-errors",
  {
    name: "website-browser-errors",
    description: "Errors the public website's pages reported from visitors' browsers.",
    filter: browserErrorRequests,
    metricDescriptor: {
      metricKind: "DELTA",
      valueType: "INT64",
      labels: [
        {
          key: "kind",
          valueType: "STRING",
          description: "script failed, file didn't load, or blocked by the security header",
        },
        { key: "page", valueType: "STRING", description: "The page's path, URL-encoded" },
      ],
    },
    labelExtractors: {
      kind: 'REGEXP_EXTRACT(httpRequest.requestUrl, "[?&]kind=([^&]*)")',
      page: 'REGEXP_EXTRACT(httpRequest.requestUrl, "[?&]page=([^&]*)")',
    },
  },
  { dependsOn: [loggingApi, websiteLogging] },
);

export const websiteBrowserErrorsQuery = new gcp.logging.SavedQuery(
  "website-browser-errors",
  {
    name: "website-browser-errors",
    displayName: "Website: errors in visitors' browsers",
    description: "Every error a page of the public website reported, with its page, message and source in the address.",
    parent: `projects/${projectId}`,
    location: "global",
    visibility: "SHARED",
    loggingQuery: {
      filter: browserErrorRequests,
      summaryFields: [{ field: "httpRequest.requestUrl" }, { field: "httpRequest.userAgent" }],
    },
  },
  { dependsOn: [loggingApi, websiteLogging] },
);

export const websiteBrowserErrorsAlert = new gcp.monitoring.AlertPolicy(
  "website-browser-errors",
  {
    displayName: "The website is failing in visitors' browsers",
    combiner: "OR",
    conditions: [
      {
        // Two let one visitor's odd browser or dropped connection pass.
        displayName: "More than 2 errors on one page in an hour",
        conditionThreshold: {
          filter: websiteBrowserErrors.name.apply(
            (name) => `metric.type="logging.googleapis.com/user/${name}" AND resource.type="firebase_domain"`,
          ),
          aggregations: [
            {
              alignmentPeriod: "3600s",
              perSeriesAligner: "ALIGN_DELTA",
              crossSeriesReducer: "REDUCE_SUM",
              groupByFields: ["metric.label.page"],
            },
          ],
          comparison: "COMPARISON_GT",
          thresholdValue: 2,
          duration: "0s",
          trigger: { count: 1 },
        },
      },
    ],
    // An open incident sends no email for new errors on its page, so it closes soon after they stop.
    alertStrategy: { autoClose: "1800s" },
    documentation: {
      mimeType: "text/markdown",
      content:
        "One of the public website's pages reported more than 2 errors from visitors' browsers in an hour. The incident names the page. The Logs Explorer's saved query \"Website: errors in visitors' browsers\" shows each one's message and source ([docs/website.md](https://cyc-seattle.github.io/platform/website/#errors)).",
    },
    notificationChannels: alertChannels.map((channel) => channel.name),
  },
  { dependsOn: monitoringApi },
);
