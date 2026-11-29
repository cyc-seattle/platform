import * as gcp from "@pulumi/gcp";
import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import type { PlatformOutputs } from "./outputs.ts";
import { checkRequests, podSpec, serviceAccount, workloadMember, type PodArgs } from "./workload.ts";

export interface ScheduledJobArgs extends PodArgs {
  /** A cron schedule, such as `0 * * * *`. */
  schedule: string;
  /** The schedule's time zone. Defaults to `America/Los_Angeles`. */
  timeZone?: string;
  /** How long one run may take, in seconds. Defaults to 3600. */
  activeDeadlineSeconds?: number;
  /**
   * How many times a failed run retries. Defaults to 0, so the next scheduled run is the retry.
   * `activeDeadlineSeconds` covers all the tries together.
   */
  backoffLimit?: number;
  /** The job's alerts. Defaults to `{ noSuccessForSeconds: 10800, onFailure: true }`. */
  alerts?: ScheduledJobAlerts;
  /**
   * Stops the scheduled runs, while a Job made from the CronJob still runs. Defaults to false. Unset,
   * it stays out of the spec, so the CronJobs deployed before it existed show no diff.
   */
  suspend?: boolean;
}

/** When a ScheduledJob emails the platform's alert channels (cyc-seattle/platform#418). */
export interface ScheduledJobAlerts {
  /**
   * Alerts when no run has succeeded for this many seconds, at most 84600 (23.5 hours). It covers a
   * CronJob that stops starting runs. A job that has never succeeded, such as a new one, doesn't
   * alert. Unset, there's no such alert.
   */
  noSuccessForSeconds?: number;
  /** Alerts when a run fails once its retries are used up, or runs out of time. */
  onFailure: boolean;
}

/** The log-based metric, written by the `infra` stack, that counts each CronJob's successful runs. */
export function cronJobSuccessMetric(namespace: string): string {
  return `${namespace}-cronjob-succeeded`;
}

/** The reasons Kubernetes gives a Job that has run out of retries or time. */
export const jobFailureReasons = ["BackoffLimitExceeded", "DeadlineExceeded"];

/**
 * A CronJob with the platform's secure defaults, and a Kubernetes ServiceAccount, both named `name`.
 * A run never overlaps the one before it. Its pods get no IAM; grant roles to `member`.
 */
export class ScheduledJob extends pulumi.ComponentResource {
  /** The pods' Workload Identity principal, for IAM grants. */
  readonly member: pulumi.Output<string>;
  readonly serviceAccountName: pulumi.Output<string>;

  constructor(name: string, args: ScheduledJobArgs, opts?: pulumi.ComponentResourceOptions) {
    super("cyc-seattle:platform:ScheduledJob", name, {}, opts);
    checkRequests("ScheduledJob", name, args.requests);

    const platform = pulumi.output(args.platform);
    const labels = { "app.kubernetes.io/name": name };
    const child = { parent: this, provider: args.provider };

    const account = serviceAccount(name, args, child);

    new k8s.batch.v1.CronJob(
      name,
      {
        metadata: { name, namespace: platform.namespace, labels },
        spec: {
          schedule: args.schedule,
          timeZone: args.timeZone ?? "America/Los_Angeles",
          concurrencyPolicy: "Forbid",
          ...(args.suspend !== undefined && { suspend: args.suspend }),
          jobTemplate: {
            metadata: { labels },
            spec: {
              activeDeadlineSeconds: args.activeDeadlineSeconds ?? 3600,
              backoffLimit: args.backoffLimit ?? 0,
              template: {
                metadata: { labels },
                spec: podSpec(name, args, account.metadata.name).apply((spec) => ({
                  ...spec,
                  restartPolicy: "Never",
                })),
              },
            },
          },
        },
      },
      child,
    );

    jobAlerts(name, platform, args.alerts ?? { noSuccessForSeconds: 10800, onFailure: true }, { parent: this });

    this.serviceAccountName = account.metadata.name;
    this.member = workloadMember(platform, this.serviceAccountName);
    this.registerOutputs({ member: this.member, serviceAccountName: this.serviceAccountName });
  }
}

function jobAlerts(
  name: string,
  platform: pulumi.Output<PlatformOutputs>,
  alerts: ScheduledJobAlerts,
  opts: pulumi.CustomResourceOptions,
): void {
  const notificationChannels = platform.alertChannels;
  const project = platform.project;

  const seconds = alerts.noSuccessForSeconds;
  if (seconds !== undefined) {
    // An absence condition waits at most 23.5 hours. A PromQL one on a log-based metric looks back at
    // most 25 hours, which is no longer (#418).
    if (seconds > 84600) {
      throw new Error(
        `ScheduledJob ${name}: alerts.noSuccessForSeconds is at most 84600 (23.5 hours), not ${seconds}.`,
      );
    }
    const hours = `${seconds / 3600} hours`;
    new gcp.monitoring.AlertPolicy(
      `${name}-no-success`,
      {
        project,
        displayName: `${name} hasn't succeeded in ${hours}`,
        combiner: "OR",
        conditions: [
          {
            displayName: `No successful run in ${hours}`,
            conditionAbsent: {
              filter: platform.apply(
                ({ cluster, namespace }) =>
                  `metric.type="logging.googleapis.com/user/${cronJobSuccessMetric(namespace)}" AND resource.type="k8s_cluster" AND resource.labels.cluster_name="${cluster}" AND metric.labels.cronjob="${name}"`,
              ),
              duration: `${seconds}s`,
              aggregations: [{ alignmentPeriod: "600s", perSeriesAligner: "ALIGN_SUM" }],
              trigger: { count: 1 },
            },
          },
        ],
        // A deleted CronJob's series stops for good, so its incident closes itself after a day.
        alertStrategy: { autoClose: "86400s" },
        documentation: {
          mimeType: "text/markdown",
          content: pulumi.interpolate`The CronJob \`${name}\` hasn't had a successful run in ${hours}. \`kubectl -n ${platform.namespace} get jobs\` lists its runs.`,
        },
        notificationChannels,
      },
      opts,
    );
  }

  if (!alerts.onFailure) return;

  new gcp.monitoring.AlertPolicy(
    `${name}-failed`,
    {
      project,
      displayName: `${name} failed`,
      combiner: "OR",
      conditions: [
        {
          displayName: "Run failed",
          conditionMatchedLog: {
            // A Job made from the CronJob, by its schedule or by hand, is named for it.
            filter: platform.apply(
              ({ project, cluster, namespace }) => `logName="projects/${project}/logs/events"
resource.type="k8s_cluster"
resource.labels.cluster_name="${cluster}"
jsonPayload.involvedObject.namespace="${namespace}"
jsonPayload.involvedObject.kind="Job"
jsonPayload.involvedObject.name=~"^${name}-"
jsonPayload.reason=(${jobFailureReasons.map((r) => `"${r}"`).join(" OR ")})`,
            ),
            labelExtractors: {
              job: "EXTRACT(jsonPayload.involvedObject.name)",
              reason: "EXTRACT(jsonPayload.reason)",
            },
          },
        },
      ],
      // A log-match condition requires a notification rate limit.
      alertStrategy: { notificationRateLimit: { period: "300s" }, autoClose: "86400s" },
      documentation: {
        mimeType: "text/markdown",
        content: pulumi.interpolate`A run of the CronJob \`${name}\` failed. \`kubectl -n ${platform.namespace} logs job/<job>\` shows its output.`,
      },
      notificationChannels,
    },
    opts,
  );
}
