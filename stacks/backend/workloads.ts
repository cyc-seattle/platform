import type * as pulumi from "@pulumi/pulumi";
import type * as k8s from "@pulumi/kubernetes";

type EnvVar = k8s.types.input.core.v1.EnvVar;

/** Where an MCP client's metadata document and redirects may live: Claude's. Loopback redirects, which
 * desktop clients use, are always allowed. */
export const MCP_CLIENT_DOMAINS = ["claude.ai", "claude.com"];

// A pure builder for the on-cluster Directus (./cluster.ts), testable without Pulumi.

export interface DirectusEnvArgs {
  domain: string;
  adminEmail: string;
  dbHost: string;
  communityRoleId: pulumi.Input<string>;
  oidcClientId: pulumi.Input<string>;
  /** The most connections Directus holds open. */
  poolMax: number;
  /** The bucket Directus keeps uploaded files in. */
  filesBucket: string;
}

/** Directus's env, as in the VM's compose file, without the secrets. */
export function directusEnv({
  domain,
  adminEmail,
  dbHost,
  communityRoleId,
  oidcClientId,
  poolMax,
  filesBucket,
}: DirectusEnvArgs): EnvVar[] {
  const site = `https://${domain}`;
  const values: Record<string, pulumi.Input<string>> = {
    DB_CLIENT: "pg",
    DB_HOST: dbHost,
    DB_PORT: "5432",
    DB_DATABASE: "directus",
    DB_USER: "directus",
    DB_POOL__MIN: "0",
    DB_POOL__MAX: String(poolMax),
    // The default, 500 ms, turned every request away during a burst of syncs and writes, the health
    // checks included (cyc-seattle/platform#426). Retry-After tells a client when to try again.
    PRESSURE_LIMITER_MAX_EVENT_LOOP_DELAY: "2000",
    PRESSURE_LIMITER_RETRY_AFTER: "5",
    // The schema apply posts every schema's snapshot to /schema/diff, which outgrew the default 1mb.
    MAX_PAYLOAD_SIZE: "10mb",
    // Google's load balancer keeps a connection to Directus open for 600 s between requests, and Node closes one
    // after 5 s. A burst after a pause went out on closed connections and came back as 503s
    // (cyc-seattle/platform#426). Directus must hold a connection longer than the load balancer does, and wait for
    // headers longer than that.
    SERVER_KEEP_ALIVE_TIMEOUT: "620000",
    SERVER_HEADERS_TIMEOUT: "621000",
    // Files outlive the pod. Directus signs in to Cloud Storage as its pod, through Workload Identity.
    STORAGE_LOCATIONS: "gcs",
    STORAGE_GCS_DRIVER: "gcs",
    STORAGE_GCS_BUCKET: filesBucket,
    ADMIN_EMAIL: adminEmail,
    PUBLIC_URL: `https://directus.${domain}`,
    // The built-in admin is the break-glass login if Authentik is down (cyc-seattle/isthmia#166).
    AUTH_PROVIDERS: "authentik",
    AUTH_AUTHENTIK_DRIVER: "openid",
    AUTH_AUTHENTIK_CLIENT_ID: oidcClientId,
    AUTH_AUTHENTIK_ISSUER_URL: `https://login.${domain}/application/o/directus/`,
    AUTH_AUTHENTIK_IDENTIFIER_KEY: "email",
    // openid-client gives up on Authentik after 3.5s by default, and Directus then turns the sign-in away as invalid.
    AUTH_AUTHENTIK_CLIENT_HTTP_TIMEOUT: "10000",
    // The portal's roster calls Directus with fetch, which needs a session cookie, not a refresh token.
    AUTH_AUTHENTIK_MODE: "session",
    AUTH_AUTHENTIK_ALLOW_PUBLIC_REGISTRATION: "true",
    AUTH_AUTHENTIK_DEFAULT_ROLE_ID: communityRoleId,
    // Directus allows a sign-in redirect only to a listed address, matched on its path too. The portal comes back to
    // `/`, and sail-team to `/plans` until it takes over `/` (cyc-seattle/sail-team#1).
    AUTH_AUTHENTIK_REDIRECT_ALLOW_LIST: `${site},${site}/plans`,
    CORS_ENABLED: "true",
    CORS_ORIGIN: site,
    CORS_CREDENTIALS: "true",
    // The settings in ./index.ts turn MCP on as well (docs/backend.md). A client registers by its metadata
    // document, never dynamically.
    MCP_OAUTH_ENABLED: "true",
    MCP_OAUTH_CIMD_ENABLED: "true",
    MCP_OAUTH_DCR_ENABLED: "false",
    MCP_OAUTH_CIMD_ALLOWED_DOMAINS: MCP_CLIENT_DOMAINS.join(","),
    MCP_OAUTH_ALLOWED_REDIRECT_DOMAINS: MCP_CLIENT_DOMAINS.join(","),
    // Empty allows no custom-scheme redirect, such as Cursor's, which Directus allows by default.
    MCP_OAUTH_ALLOWED_CUSTOM_REDIRECTS: "",
  };
  return Object.entries(values).map(([name, value]) => ({ name, value }));
}

/** Directus's mail settings: the Workspace SMTP relay, greeted as `helloHostname`, or the CI stack's Mailpit. */
export function mailEnv(mail: { helloHostname: string } | "mailpit"): EnvVar[] {
  const values: Record<string, string> = {
    EMAIL_TRANSPORT: "smtp",
    EMAIL_FROM: "noreply@cyccommunitysailing.org",
    ...(mail === "mailpit"
      ? { EMAIL_SMTP_HOST: "mailpit", EMAIL_SMTP_PORT: "1025", EMAIL_SMTP_IGNORE_TLS: "true" }
      : // The relay admits by IP, so it needs no password, and takes STARTTLS on 587.
        {
          EMAIL_SMTP_HOST: "smtp-relay.gmail.com",
          EMAIL_SMTP_PORT: "587",
          EMAIL_SMTP_SECURE: "false",
          // Nodemailer otherwise says EHLO [127.0.0.1], since a pod's hostname has no dot, and the relay turns
          // some of those away with "421 4.7.0 Try again later".
          EMAIL_SMTP_NAME: mail.helloHostname,
        }),
    EMAIL_SMTP_POOL: "false",
  };
  return Object.entries(values).map(([name, value]) => ({ name, value }));
}
