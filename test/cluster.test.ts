import * as pulumi from "@pulumi/pulumi";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BOTS } from "../stacks/backend/monitoring.cjs";

// The real list is keyed by CYC's domain, and this test's prod domain is example.team.
vi.mock("../src/web-service.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/web-service.ts")>()),
  publicHostnames: { "example.team": ["mail.example.org"] },
}));

// Vitest's module transform rewrites the provider's `await import()` into a function Pulumi can't
// serialize, so this stands in for it. test/directus-serialize.test.ts serializes the real one in Node.
vi.mock("../stacks/infra/hosting-logging.ts", async () => {
  const pulumi = await import("@pulumi/pulumi");
  class HostingCloudLogging extends pulumi.CustomResource {
    constructor(name: string, args: pulumi.Inputs, opts?: pulumi.CustomResourceOptions) {
      super("test:hosting:CloudLogging", name, args, opts);
    }
  }
  return { HostingCloudLogging };
});

interface Created {
  type: string;
  name: string;
  inputs: any;
}

const created: Created[] = [];
const byName = (type: string, name: string) => created.find((r) => r.type === type && r.name === name)!.inputs;

const stackOutputs: Record<string, Record<string, unknown>> = {
  "organization/bootstrap/prod": {
    gkeNodes: { email: "gke-nodes@example-project.iam.gserviceaccount.com" },
    deployRunner: { member: "serviceAccount:deploy-runner@example-project.iam.gserviceaccount.com" },
    stateBackends: {
      prod: { url: "gs://example-project-pulumi-prod" },
    },
  },
};

const instances: Record<string, [string, string]> = {
  substrate: ["example-project:us-west1:substrate-1234", "10.159.0.5"],
};

beforeAll(async () => {
  await pulumi.runtime.setMocks(
    {
      newResource: (args) => {
        created.push({ type: args.type, name: args.name, inputs: args.inputs });
        if (args.type === "pulumi:pulumi:StackReference") {
          return { id: args.name, state: { outputs: stackOutputs[args.name] } };
        }
        if (args.type === "gcp:container/cluster:Cluster") {
          const state = {
            ...args.inputs,
            controlPlaneEndpointsConfig: { dnsEndpointConfig: { endpoint: "gke-example.us-west1.gke.goog" } },
          };
          return { id: `${args.name}_id`, state };
        }
        if (args.type === "gcp:sql/databaseInstance:DatabaseInstance") {
          const [connectionName, privateIpAddress] = instances[args.name]!;
          return { id: `${args.name}_id`, state: { ...args.inputs, connectionName, privateIpAddress } };
        }
        if (args.type === "gcp:compute/globalAddress:GlobalAddress") {
          return {
            id: `${args.name}_id`,
            state: { ...args.inputs, name: `${args.name}_name`, address: "203.0.113.10" },
          };
        }
        if (args.type === "gcp:certificatemanager/dnsAuthorization:DnsAuthorization") {
          const challenge = {
            name: `_acme-challenge.${args.inputs.domain}.`,
            type: "CNAME",
            data: "challenge.example.",
          };
          return { id: `${args.name}_id`, state: { ...args.inputs, dnsResourceRecords: [challenge] } };
        }
        // Stands in for Pulumi's autonaming.
        const name = args.type.startsWith("gcp:") ? { name: `${args.name}_name` } : {};
        return { id: `${args.name}_id`, state: { ...name, ...args.inputs } };
      },
      call: (args) => {
        switch (args.token) {
          case "gcp:organizations/getProject:getProject":
            return { ...args.inputs, number: "123456789" };
          default:
            return args.inputs;
        }
      },
    },
    "infra",
  );
  pulumi.runtime.setConfig("gcp:project", "example-project");
  pulumi.runtime.setConfig("gcp:region", "us-west1");
  pulumi.runtime.setConfig("infra:bootstrapStack", "organization/bootstrap/prod");
  pulumi.runtime.setConfig("infra:externalDomain", "example.org");
  pulumi.runtime.setConfig("infra:redirectDomains", JSON.stringify(["example.com"]));
  pulumi.runtime.setConfig("infra:internalDomain", "example.team");
  pulumi.runtime.setConfig("infra:shortDomain", "example.link");
  pulumi.runtime.setConfig("infra:alertEmails", JSON.stringify(["alerts@example.org"]));
  // The modules build their resources on import, so they load only after the mocks are set.
  await import("../stacks/infra/index.ts");
  await new Promise((r) => setImmediate(r));
});

describe("cluster", () => {
  const cluster = () => byName("gcp:container/cluster:Cluster", "cyc");

  it("is Autopilot on the Regular channel, with private nodes run as gke-nodes", () => {
    expect(cluster()).toMatchObject({
      name: "cyc",
      location: "us-west1",
      enableAutopilot: true,
      releaseChannel: { channel: "REGULAR" },
      privateClusterConfig: { enablePrivateNodes: true },
      clusterAutoscaling: {
        autoProvisioningDefaults: { serviceAccount: "gke-nodes@example-project.iam.gserviceaccount.com" },
      },
      deletionProtection: true,
    });
  });

  it("has only the DNS-based control-plane endpoint", () => {
    expect(cluster().controlPlaneEndpointsConfig).toEqual({
      dnsEndpointConfig: { allowExternalTraffic: true },
      ipEndpointsConfig: { enabled: false },
    });
  });

  it("declares the private endpoint GKE sets when there is no IP endpoint", () => {
    expect(cluster().privateClusterConfig).toEqual({ enablePrivateNodes: true, enablePrivateEndpoint: true });
  });

  it("serves the Gateway API's standard channel", () => {
    expect(cluster().gatewayApiConfig).toEqual({ channel: "CHANNEL_STANDARD" });
  });

  it("sends only GKE's free system metrics, none billed as Managed Prometheus samples", () => {
    expect(cluster().monitoringConfig).toEqual({
      enableComponents: ["SYSTEM_COMPONENTS"],
      managedPrometheus: { enabled: true },
      advancedDatapathObservabilityConfig: { enableMetrics: true, enableRelay: false },
    });
  });

  it("uses the cluster subnet and its ranges", () => {
    expect(cluster()).toMatchObject({
      network: "substrate_id",
      subnetwork: "cluster_id",
      ipAllocationPolicy: { clusterSecondaryRangeName: "pods", servicesSecondaryRangeName: "services" },
    });
  });
});

describe("Kubernetes provider", () => {
  // Renaming it would replace every Kubernetes resource in the stack.
  const provider = () => byName("pulumi:providers:kubernetes", "cyc");

  it("keeps its name, and is pinned to the cluster", () => {
    expect(provider().clusterIdentifier).toBe("cyc_id");
  });

  it("talks to the cluster's DNS endpoint through the auth plugin, with no token in its kubeconfig", () => {
    // A token would change the kubeconfig, and so the provider, on every run.
    expect(JSON.parse(provider().kubeconfig)).toMatchObject({
      clusters: [{ cluster: { server: "https://gke-example.us-west1.gke.goog" } }],
      users: [
        { user: { exec: { command: "gke-gcloud-auth-plugin", args: ["--use_application_default_credentials"] } } },
      ],
    });
    expect(provider().kubeconfig).not.toContain("token");
  });
});

describe("Gateway", () => {
  const gateway = () => byName("kubernetes:gateway.networking.k8s.io/v1:Gateway", "shared");
  const listener = (name: string) => gateway().spec.listeners.find((l: { name: string }) => l.name === name);

  it("is the global external managed class on the static address, with the certificate map", () => {
    expect(gateway()).toMatchObject({
      metadata: { name: "shared", namespace: "gateway", annotations: { "networking.gke.io/certmap": "gateway_name" } },
      spec: {
        gatewayClassName: "gke-l7-global-external-managed",
        addresses: [{ type: "NamedAddress", value: "gateway_name" }],
      },
    });
  });

  it("admits only routes from its own namespace on HTTP", () => {
    expect(listener("http")).toEqual({
      name: "http",
      protocol: "HTTP",
      port: 80,
      allowedRoutes: { namespaces: { from: "Same" } },
    });
  });

  it("only redirects HTTP to HTTPS", () => {
    const routes = created.filter((r) => r.type === "kubernetes:gateway.networking.k8s.io/v1:HTTPRoute");
    expect(routes.map((r) => r.inputs)).toEqual([
      {
        apiVersion: "gateway.networking.k8s.io/v1",
        kind: "HTTPRoute",
        metadata: { name: "http-redirect", namespace: "gateway" },
        spec: {
          parentRefs: [{ name: "shared", sectionName: "http" }],
          rules: [{ filters: [{ type: "RequestRedirect", requestRedirect: { scheme: "https", statusCode: 301 } }] }],
        },
      },
    ]);
  });

  it.each([
    ["https-prod", "example.team", "prod"],
    ["https-prod-wildcard", "*.example.team", "prod"],
    ["https-prod-mail", "mail.example.org", "prod"],
  ])("admits %s routes only from namespaces labeled %s", (name: string, hostname: string, environment: string) => {
    expect(listener(name)).toEqual({
      name,
      hostname,
      protocol: "HTTPS",
      port: 443,
      allowedRoutes: {
        kinds: [{ kind: "HTTPRoute" }],
        namespaces: { from: "Selector", selector: { matchLabels: { "cycsail.team/environment": environment } } },
      },
    });
  });

  it("has no other listeners", () => {
    expect(gateway().spec.listeners.map((l: { name: string }) => l.name)).toEqual([
      "http",
      "https-prod",
      "https-prod-wildcard",
      "https-prod-mail",
    ]);
  });
});

describe("prod certificate and DNS", () => {
  it("covers the domain and its subdomains", () => {
    expect(byName("gcp:certificatemanager/certificate:Certificate", "prod")).toMatchObject({
      managed: { domains: ["example.team", "*.example.team"], dnsAuthorizations: ["prod_id"] },
    });
  });

  it("proves control of the domain with the authorization's CNAME", () => {
    expect(byName("gcp:dns/recordSet:RecordSet", "prod-dns-authorization")).toMatchObject({
      managedZone: "internal_name",
      name: "_acme-challenge.example.team.",
      type: "CNAME",
    });
  });

  it.each([
    ["prod", "example.team"],
    ["prod-wildcard", "*.example.team"],
  ])("maps %s to the certificate", (name: string, hostname: string) => {
    expect(byName("gcp:certificatemanager/certificateMapEntry:CertificateMapEntry", name)).toMatchObject({
      map: "gateway_name",
      hostname,
      certificates: ["prod_id"],
    });
  });

  it("writes no A records in the internal zone, which the apps own", () => {
    const records = created.filter(
      (r) =>
        r.type === "gcp:dns/recordSet:RecordSet" && r.inputs.managedZone === "internal_name" && r.inputs.type === "A",
    );
    expect(records).toEqual([]);
  });
});

describe("prod namespace", () => {
  const ofProd = (type: string) => created.filter((r) => r.type === type && r.inputs.metadata?.namespace === "prod");

  it("carries the environment label and the restricted Pod Security Standard", () => {
    expect(byName("kubernetes:core/v1:Namespace", "prod").metadata).toEqual({
      name: "prod",
      labels: { "cycsail.team/environment": "prod", "pod-security.kubernetes.io/enforce": "restricted" },
    });
  });

  it("caps total requests and allows no load balancer or node port", () => {
    const [quota] = ofProd("kubernetes:core/v1:ResourceQuota");
    expect(quota!.inputs.spec.hard).toEqual({
      "requests.cpu": "3",
      "requests.memory": "8Gi",
      pods: "20",
      "services.loadbalancers": "0",
      "services.nodeports": "0",
    });
  });

  it("defaults and caps each container's requests", () => {
    const [limitRange] = ofProd("kubernetes:core/v1:LimitRange");
    expect(limitRange!.inputs.spec.limits).toEqual([
      {
        type: "Container",
        default: { cpu: "250m", memory: "512Mi" },
        defaultRequest: { cpu: "250m", memory: "512Mi" },
        max: { cpu: "2", memory: "4Gi" },
      },
    ]);
  });

  it("denies ingress from other namespaces, except the load balancer's, on any port", () => {
    expect(byName("kubernetes:networking.k8s.io/v1:NetworkPolicy", "prod-isolation").spec).toEqual({
      podSelector: {},
      policyTypes: ["Ingress"],
      ingress: [
        { from: [{ podSelector: {} }] },
        { from: [{ ipBlock: { cidr: "35.191.0.0/16" } }, { ipBlock: { cidr: "130.211.0.0/22" } }] },
      ],
    });
  });

  it("has no other policy", () => {
    const policies = ofProd("kubernetes:networking.k8s.io/v1:NetworkPolicy");
    expect(policies.map((p) => p.inputs.metadata.name)).toEqual(["deny-other-namespaces"]);
  });

  it("binds no one, because deploy-runner's container.admin covers it", () => {
    expect(ofProd("kubernetes:rbac.authorization.k8s.io/v1:RoleBinding")).toEqual([]);
    expect(ofProd("kubernetes:rbac.authorization.k8s.io/v1:Role")).toEqual([]);
  });
});

describe("prod platform outputs", () => {
  const object = () => byName("gcp:storage/bucketObject:BucketObject", "prod-platform-outputs");

  it("lives at platform/outputs.json in prod's state bucket", () => {
    expect(object()).toMatchObject({ bucket: "example-project-pulumi-prod", name: "platform/outputs.json" });
  });

  it("holds prod's values", () => {
    expect(JSON.parse(object().content.value)).toEqual({
      project: "example-project",
      projectNumber: "123456789",
      region: "us-west1",
      cluster: "cyc",
      clusterEndpoint: "gke-example.us-west1.gke.goog",
      namespace: "prod",
      gateway: { name: "shared", namespace: "gateway" },
      domain: "example.team",
      sqlConnectionName: "example-project:us-west1:substrate-1234",
      sqlHost: "10.159.0.5",
      gatewayAddress: "203.0.113.10",
      registry: "us-west1-docker.pkg.dev/example-project/artifact-docker-repository",
      alertChannels: ["alerts-0_name"],
    });
  });
});

describe("Job alerts", () => {
  it("email each address in alertEmails, kept secret and out of the names", () => {
    const channel = byName("gcp:monitoring/notificationChannel:NotificationChannel", "alerts-0");
    expect(channel).toMatchObject({ type: "email", displayName: "Prod alerts 1" });
    // A secret reaches the mocks wrapped with Pulumi's secret signature.
    expect(channel.labels).toMatchObject({
      [pulumi.runtime.specialSigKey]: pulumi.runtime.specialSecretSig,
      value: { email_address: "alerts@example.org" },
    });
  });

  it("count each prod CronJob's successful Jobs", () => {
    const metric = byName("gcp:logging/metric:Metric", "cronjob-succeeded");
    expect(metric.name).toBe("prod-cronjob-succeeded");
    expect(metric.filter).toContain('jsonPayload.involvedObject.namespace="prod"');
    expect(metric.filter).toContain('jsonPayload.reason="SawCompletedJob"');
    expect(metric.filter).toContain('jsonPayload.message=~": Complete$"');
    expect(metric.labelExtractors).toEqual({ cronjob: "EXTRACT(jsonPayload.involvedObject.name)" });
  });

  it("leave each CronJob's alerts to its ScheduledJob", () => {
    const policies = created.filter((r) => r.type === "gcp:monitoring/alertPolicy:AlertPolicy").map((r) => r.name);
    expect(policies).not.toContain("job-failed");
    expect(policies).not.toContain("cronjob-absent");
  });
});

describe("backup alerts", () => {
  const policy = (name: string) => byName("gcp:monitoring/alertPolicy:AlertPolicy", name);

  it("email the alert addresses", () => {
    for (const name of ["backup-failed", "backup-absent"]) {
      expect(policy(name).notificationChannels).toEqual(["alerts-0_name"]);
    }
  });

  it("alert on a failed run of the backup Workflow", () => {
    const [condition] = policy("backup-failed").conditions;
    expect(condition.conditionMatchedLog.filter).toBe(
      'resource.type="workflows.googleapis.com/Workflow"\nresource.labels.workflow_id="backup"\njsonPayload.backup="failed"',
    );
  });

  it("count each database and bucket copied", () => {
    const metric = byName("gcp:logging/metric:Metric", "backup-finished");
    expect(metric.filter).toContain('jsonPayload.backup="finished"');
    expect(metric.labelExtractors).toEqual({ item: "EXTRACT(jsonPayload.item)" });
  });

  it("alert on each one not copied in 23.5 hours, the longest an absence condition waits", () => {
    const [condition] = policy("backup-absent").conditions;
    expect(condition.conditionAbsent).toMatchObject({
      filter:
        'metric.type="logging.googleapis.com/user/prod-backup-finished" AND resource.type="workflows.googleapis.com/Workflow"',
      duration: "84600s",
    });
    expect(condition.conditionAbsent.aggregations[0].crossSeriesReducer).toBeUndefined();
  });
});

describe("alert policies", () => {
  it("restrict each metric condition to a resource type, which Monitoring requires", () => {
    const conditions = created
      .filter((r) => r.type === "gcp:monitoring/alertPolicy:AlertPolicy")
      .flatMap((r) => r.inputs.conditions.map((c: Record<string, any>) => [r.name, c] as const));
    const filters = conditions.flatMap(([name, c]) =>
      [c.conditionThreshold, c.conditionAbsent].filter(Boolean).map((m) => [name, m.filter as string] as const),
    );
    expect(filters.length).toBeGreaterThan(0);
    for (const [name, filter] of filters) expect(filter, name).toMatch(/resource\.type\s*=/);
  });
});

describe("Directus 503 alert", () => {
  it("counts the load balancer's 503s for prod's Directus, by why it sent them", () => {
    const metric = byName("gcp:logging/metric:Metric", "directus-503");
    expect(metric.name).toBe("prod-directus-503");
    expect(metric.filter).toBe(
      'resource.type="http_load_balancer"\nresource.labels.backend_service_name=~"-prod-directus-80-"\nhttpRequest.status=503',
    );
    expect(metric.labelExtractors).toEqual({ status_details: "EXTRACT(jsonPayload.statusDetails)" });
  });

  it("emails the alert addresses after more than 5 in 5 minutes", () => {
    const policy = byName("gcp:monitoring/alertPolicy:AlertPolicy", "directus-unavailable");
    expect(policy.notificationChannels).toEqual(["alerts-0_name"]);
    expect(policy.conditions[0].conditionThreshold).toMatchObject({
      filter: 'metric.type="logging.googleapis.com/user/prod-directus-503" AND resource.type="l7_lb_rule"',
      comparison: "COMPARISON_GT",
      thresholdValue: 5,
      aggregations: [{ alignmentPeriod: "300s", perSeriesAligner: "ALIGN_DELTA", crossSeriesReducer: "REDUCE_SUM" }],
    });
  });
});

describe("uptime checks", () => {
  const checks = () => created.filter((r) => r.type === "gcp:monitoring/uptimeCheckConfig:UptimeCheckConfig");
  const policy = (name: string) => byName("gcp:monitoring/alertPolicy:AlertPolicy", name);

  it("check each public address over HTTPS, validating its certificate", () => {
    expect(
      Object.fromEntries(checks().map((r) => [r.inputs.monitoredResource.labels.host, r.inputs.httpCheck.path])),
    ).toEqual({
      "example.team": "/",
      "directus.example.team": "/server/info",
      "login.example.team": "/-/health/live/",
      "example.org": "/",
      "www.example.org": "/",
      "example.com": "/",
      "example.link": "/",
      "mail.example.org": "/health",
    });
    for (const { inputs } of checks()) {
      expect(inputs.httpCheck).toMatchObject({ port: 443, useSsl: true, validateSsl: true });
      expect(inputs.selectedRegions).toHaveLength(3);
    }
  });

  it("accept a redirect only from www, which redirects to the bare domain", () => {
    const redirects = checks()
      .filter((r) =>
        r.inputs.httpCheck.acceptedResponseStatusCodes.some((c: any) => c.statusClass === "STATUS_CLASS_3XX"),
      )
      .map((r) => r.inputs.monitoredResource.labels.host);
    expect(redirects).toEqual(["www.example.org"]);
  });

  it("alert when 2 of 3 regions fail an address for 5 minutes", () => {
    const { conditionThreshold } = policy("site-down").conditions[0];
    expect(conditionThreshold).toMatchObject({ comparison: "COMPARISON_GT", thresholdValue: 1, duration: "300s" });
    expect(conditionThreshold.aggregations[0]).toMatchObject({
      crossSeriesReducer: "REDUCE_COUNT_FALSE",
      groupByFields: ["resource.label.host"],
    });
  });

  it("alert when a certificate has under 14 days left", () => {
    const { conditionThreshold } = policy("certificate-expiring").conditions[0];
    expect(conditionThreshold.filter).toContain("uptime_check/time_until_ssl_cert_expires");
    expect(conditionThreshold).toMatchObject({ comparison: "COMPARISON_LT", thresholdValue: 14 });
  });
});

describe("website errors", () => {
  const siteRequests = `logName="projects/example-project/logs/firebasehosting.googleapis.com%2Fwebrequests"
resource.type="firebase_domain"
resource.labels.site_name="csc-website"`;

  it("turn on Hosting's Cloud Logging for the site", () => {
    expect(byName("test:hosting:CloudLogging", "website-logging")).toMatchObject({
      project: "example-project",
      site: "csc-website",
    });
  });

  it("count the site's responses of 400 or more, by path and status", () => {
    const metric = byName("gcp:logging/metric:Metric", "website-errors");
    expect(metric.filter).toBe(
      `${siteRequests}\nhttpRequest.status>=400\nNOT httpRequest.userAgent:"cyc-website-check-bot"`,
    );
    expect(metric.labelExtractors).toEqual({
      path: 'REGEXP_EXTRACT(httpRequest.requestUrl, "^https?://[^/]+([^?#]*)")',
      status: "EXTRACT(httpRequest.status)",
    });
  });

  it("email the alert addresses after more than 10 at one path in an hour", () => {
    const policy = byName("gcp:monitoring/alertPolicy:AlertPolicy", "website-errors");
    expect(policy.notificationChannels).toEqual(["alerts-0_name"]);
    expect(policy.alertStrategy).toEqual({ autoClose: "86400s" });
    expect(policy.conditions[0].conditionThreshold).toMatchObject({
      filter: 'metric.type="logging.googleapis.com/user/website-errors" AND resource.type="firebase_domain"',
      comparison: "COMPARISON_GT",
      thresholdValue: 10,
      aggregations: [
        {
          alignmentPeriod: "3600s",
          perSeriesAligner: "ALIGN_DELTA",
          crossSeriesReducer: "REDUCE_SUM",
          groupByFields: ["metric.label.path"],
        },
      ],
    });
  });

  it("save a shared query of the site's 404s", () => {
    expect(byName("gcp:logging/savedQuery:SavedQuery", "website-not-found")).toMatchObject({
      parent: "projects/example-project",
      location: "global",
      visibility: "SHARED",
      loggingQuery: { filter: `${siteRequests}\nhttpRequest.status=404` },
    });
  });

  it("count the errors pages report from visitors' browsers, by kind and page", () => {
    const metric = byName("gcp:logging/metric:Metric", "website-browser-errors");
    const filter = `${siteRequests}\nhttpRequest.requestUrl=~"^https?://[^/]+/client-error[.]txt[?]"
httpRequest.requestUrl=~"[?&]kind=(script|blocked)(&|$)"
NOT httpRequest.userAgent=~"${BOTS}"`;
    expect(metric.filter).toBe(filter);
    expect(metric.labelExtractors).toEqual({
      kind: 'REGEXP_EXTRACT(httpRequest.requestUrl, "[?&]kind=([^&]*)")',
      page: 'REGEXP_EXTRACT(httpRequest.requestUrl, "[?&]page=([^&]*)")',
    });
    expect(byName("gcp:logging/savedQuery:SavedQuery", "website-browser-errors")).toMatchObject({
      visibility: "SHARED",
      loggingQuery: { filter },
    });
  });

  it("email the alert addresses after more than 2 browser errors on one page in an hour", () => {
    const policy = byName("gcp:monitoring/alertPolicy:AlertPolicy", "website-browser-errors");
    expect(policy.notificationChannels).toEqual(["alerts-0_name"]);
    expect(policy.conditions[0].conditionThreshold).toMatchObject({
      filter: 'metric.type="logging.googleapis.com/user/website-browser-errors" AND resource.type="firebase_domain"',
      comparison: "COMPARISON_GT",
      thresholdValue: 2,
      aggregations: [{ alignmentPeriod: "3600s", groupByFields: ["metric.label.page"] }],
    });
  });
});

describe("Artifact Registry", () => {
  const repository = () => byName("gcp:artifactregistry/repository:Repository", "artifact-repository");

  it("keeps each image's 10 newest versions and deletes the rest after 7 days", () => {
    expect(repository().cleanupPolicies).toEqual([
      { id: "delete-old", action: "DELETE", condition: { tagState: "ANY", olderThan: "7d" } },
      { id: "keep-recent", action: "KEEP", mostRecentVersions: { keepCount: 10 } },
    ]);
    expect(repository().cleanupPolicyDryRun).toBeUndefined();
  });
});

describe("log exclusions", () => {
  const exclusions = () => created.filter((r) => r.type === "gcp:logging/projectExclusion:ProjectExclusion");

  it("drop node and kube-system logs below WARNING, and load balancer requests that didn't fail", () => {
    expect(Object.fromEntries(exclusions().map((r) => [r.name, r.inputs.filter]))).toEqual({
      "node-info": 'resource.type="k8s_node" AND severity<WARNING',
      "kube-system-info":
        'resource.type="k8s_container" AND resource.labels.namespace_name="kube-system" AND severity<WARNING',
      "load-balancer-ok": 'resource.type="http_load_balancer" AND httpRequest.status<400',
    });
  });

  it("never exclude an app's logs", () => {
    for (const { inputs } of exclusions()) {
      expect(inputs.filter).not.toMatch(/namespace_name="prod"/);
    }
  });
});

describe("external zone", () => {
  const zoneRecords = () =>
    created.filter((r) => r.type === "gcp:dns/recordSet:RecordSet" && r.inputs.managedZone === "external_name");
  const records = () => zoneRecords().filter((r) => !r.name.startsWith("prod-mail"));

  it("points mail. at the Gateway, with a certificate for it alone", () => {
    expect(byName("gcp:dns/recordSet:RecordSet", "prod-mail")).toMatchObject({
      name: "mail.example.org.",
      type: "A",
      rrdatas: ["203.0.113.10"],
    });
    expect(zoneRecords().map((r) => r.name)).toContain("prod-mail-dns-authorization");
    expect(byName("gcp:certificatemanager/certificate:Certificate", "prod-mail-2").managed.domains).toEqual([
      "mail.example.org",
    ]);
    expect(byName("gcp:certificatemanager/certificateMapEntry:CertificateMapEntry", "prod-mail").hostname).toBe(
      "mail.example.org",
    );
  });

  it("answers Firebase Hosting's web records, Google mail and its DKIM, Mailchimp's DKIM, and Firebase Hosting's ownership and ACME challenges", () => {
    expect(Object.fromEntries(records().map((r) => [`${r.inputs.name} ${r.inputs.type}`, r.inputs.rrdatas]))).toEqual({
      "example.org. A": ["199.36.158.100"],
      "www.example.org. CNAME": ["csc-website.web.app."],
      "example.org. MX": [
        "1 aspmx.l.google.com.",
        "5 alt1.aspmx.l.google.com.",
        "5 alt2.aspmx.l.google.com.",
        "10 alt3.aspmx.l.google.com.",
        "10 alt4.aspmx.l.google.com.",
      ],
      "example.org. TXT": [
        '"google-site-verification=ljnCtIm2Fg6jW45IWhaoJa2arfDh9Bw1y5_Kua9I3uM"',
        '"v=spf1 include:_spf.google.com include:amazonses.com ~all"',
        '"hosting-site=csc-website"',
      ],
      "_dmarc.example.org. TXT": ['"v=DMARC1; p=none;"'],
      "_acme-challenge.example.org. TXT": ['"T124lm6FqE4dUdYqsLX9sqeBwBctdcpOxVW28RoMY3E"'],
      "_acme-challenge.www.example.org. TXT": ['"jCA4CEqh85ntIdLfhoJc6N1h5S5B6uk5M9auHabjI1g"'],
      "dkim._domainkey.example.org. TXT": [
        '"v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDYuvAoyG5PDrZ/DjvaHzTIMBomgTo/RdDdz1cu0FAjKSUJ9RUsu3Be5knJJtoaVo6zf+QwPZqpX6vplf/C8ATMvXnHtPMvSuDJO9Wjbam6iMvQ8S3PJUM7DzWPCbCuMwXGGaq9JwNGKHQjPWsx8x50NmM+IJyfbzWwYoecr46xTwIDAQAB"',
      ],
      "k2._domainkey.example.org. CNAME": ["dkim2.mcsv.net."],
      "k3._domainkey.example.org. CNAME": ["dkim3.mcsv.net."],
    });
  });
});
