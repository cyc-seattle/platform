# Manual setup steps

Most of the platform is code. A few steps can't be: they live in Google consoles or need a
super-admin, whose credentials the access policy keeps out of automation. This doc records each one,
so setting up a fresh environment doesn't rely on memory.

Legend: `[ ]` = to do for a new setup, `[x]` = done for the current production setup.

## 1. Project and organization (super-admin)

Done as a Workspace **super-admin** (`master@cyccommunitysailing.org`). Reserved to super-admins per
the access policy — not day-to-day deploy identities.

- [x] GCP project `cyc-admin-scripts` created under the org.
- [x] Org policy / project-root IAM as needed.
- [ ] Any Google API that must be enabled by hand (most are enabled in code via the `enableService`
      helper; enable by hand only if a chicken-and-egg case appears).

## 2. Deployer identity and access

Done as a Workspace **super-admin**, granting a human, not code, since these are IAM-policy grants
on the org's and project's break-glass access.

- [ ] `roles/resourcemanager.organizationAdmin` on the org, so the deployer can manage IAM without
      super-admin credentials.
- [ ] `roles/owner` on project `cyc-admin-scripts`, so `pulumi up` works.

```sh
gcloud organizations add-iam-policy-binding <ORG_ID> --member="user:<deployer-email>" --role="roles/resourcemanager.organizationAdmin" --condition=None
```

Google refuses `roles/owner` for an external principal over the API. Grant it in the
[IAM console](https://console.cloud.google.com/iam-admin/iam?project=cyc-admin-scripts) instead:
add the principal, role **Basic → Owner**, then have them accept the emailed invitation.

Then add the deployer to `bootstrap:humanDeployers` in `stacks/bootstrap/Pulumi.prod.yaml`, and
apply `bootstrap`. That grants the Pulumi state buckets and keys.

## 3. Who merges and approves prod deploys

`bootstrap` creates two teams empty, and their members are added by hand (#212, #280):

- `maintainers` merge to `main` and approve prod deploys. With no member, nothing merges and no
  deploy is approved.
- `contributors` push branches and open PRs, but can't merge. Other org members only read.

```sh
gh api -X PUT orgs/cyc-seattle/teams/<maintainers or contributors>/memberships/<github-login> -f role=member
```

- [x] The current maintainer is a member of `maintainers`.

## 4. The Workspace SMTP relay admits the cluster

Prod's pods send mail through `smtp-relay.gmail.com:587`, which admits senders by IP. The cluster's
Cloud NAT sends from one static address, the `infra` stack's `natAddress` output. As a Workspace
super-admin, add it in the Admin console under **Apps → Google Workspace → Gmail → Routing → SMTP
relay service**, to the allowed IP addresses of the relay's rule:

```sh
pulumi stack output natAddress --cwd stacks/infra --stack prod
```

- [x] The relay admits `natAddress`.

## 5. Secret values (Secret Manager)

Pods read their secrets from Kubernetes Secrets that the deploy writes. Secret Manager holds the
external credentials, set by hand: Pulumi declares only the container, and the value is added out of
band and never committed:

```sh
printf %s 'THE_VALUE' | gcloud secrets versions add SECRET_ID --data-file=- --project cyc-admin-scripts
```

The rest, marked below, are internal keys with no meaningful human choice. Pulumi generates them as
`random` resources. Prod's also keep the Secret Manager copies they had on the VM
(`stacks/backend/prod-state.ts` and `stacks/authentik/prod-secrets.ts`), so they're listed for completeness.

| Secret ID                           | Used by       | Source of the value                                                                                    |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------ |
| `clubspot-username`                 | clubspot-sync | TheClubSpot login email                                                                                |
| `clubspot-password`                 | clubspot-sync | TheClubSpot login password                                                                             |
| `directus-license-key`              | Directus      | The Open Innovation Grant's license key (§6). Required for the Community and Team roles' rules         |
| `directus-key`                      | Directus      | **Pulumi-generated.**                                                                                  |
| `directus-secret`                   | Directus      | **Pulumi-generated.**                                                                                  |
| `directus-db-password`              | Directus      | **Pulumi-generated**, and set on the `directus` Cloud SQL user too                                     |
| `directus-admin-bootstrap-password` | Directus      | **Pulumi-generated.** The built-in admin, which the `Directus*` resources sign in as                   |
| `directus-oidc-client-secret`       | Directus      | **Pulumi-generated** by Authentik before cyc-seattle/workplace#6. See [backend.md](backend.md#outputs) |
| `directus-community-role-id`        | nothing       | **Pulumi-generated**, from the Community role's ID. The cluster passes the ID to Directus directly     |
| `clubspot-sync-directus-token`      | clubspot-sync | **Pulumi-generated.** Its machine user's Directus token                                                |
| `gsuite-sync-directus-token`        | gsuite-sync   | **Pulumi-generated.** Its machine user's Directus token                                                |
| `csc-website-directus-token`        | csc-website   | **Pulumi-generated.** The website build's Directus token, which cyc-seattle/csc-website's build reads  |
| `csc-website-publish-key`           | Directus      | The private key of the GitHub App that starts the website's publish workflow (§6)                      |
| `google-oauth-client-id`            | Authentik     | The Google OAuth client's ID (§8)                                                                      |
| `google-oauth-client-secret`        | Authentik     | The Google OAuth client's secret (§8)                                                                  |
| `authentik-secret-key`              | Authentik     | **Pulumi-generated.**                                                                                  |
| `authentik-db-password`             | Authentik     | **Pulumi-generated**, and set on the `authentik` Cloud SQL user too                                    |
| `authentik-bootstrap-token`         | Authentik     | **Pulumi-generated.** akadmin's API token, used only to create the `pulumi` service account and token  |
| `authentik-api-token`               | Authentik     | **Pulumi-generated.** The `pulumi` service account's token, which `authentik` signs in with            |
| `authentik-bootstrap-password`      | Authentik     | **Pulumi-generated.** akadmin's break-glass login (§8)                                                 |
| `inbox-app-key`                     | FreeScout     | **Pulumi-generated.** Encrypts each mailbox's Google sign-in, so a restore needs it (§11)              |
| `inbox-admin-password`              | FreeScout     | **Pulumi-generated.** The break-glass admin, for when Authentik is down (§11)                          |
| `inbox-oauth-licence`               | nobody        | The OAuth & Social Login module's licence key, kept for a rebuild (§11)                                |
| `inbox-api-licence`                 | nobody        | The API & Webhooks module's licence key, kept for a rebuild (§11)                                      |
| `claude-reader-key`                 | Claude        | **Pulumi-generated.** The key Claude's cloud sessions read logs with (§17)                             |

## 6. Directus (`directus.<domain>`)

[backend.md](backend.md) describes what the `backend` stack deploys. Directus authenticates through
its own `authentik` OIDC provider and enforces roles itself, with no forward-auth gate in front. The
built-in admin (`directus-admin-bootstrap-password`, §5) is the break-glass login if Authentik is
down.

- [ ] Create a `clubspot_promoted_fields` row with `target_field: school` and the Clubspot labels to match
      (see [syncs.md](syncs.md#clubspot-sync)).
- [ ] Set `directus-license-key` (§5) before Directus first boots, and renew the grant each year.
- [ ] Make the GitHub App that publishes the website when its content changes
      ([website.md](website.md#publishing)), in prod only:
  1. In the `cyc-seattle` organization's settings, under **Developer settings → GitHub Apps**, create
     an App. Turn its webhook off, give it one repository permission, **Actions: Read and write**,
     and let it be installed only on this account.
  2. Install it on **Only select repositories**: `csc-website`.
  3. Generate a private key, and set the downloaded file as `csc-website-publish-key` (§5):
     `gcloud secrets versions add csc-website-publish-key --data-file=<the .pem file> --project cyc-admin-scripts`.
     Then delete the file.
  4. Set `backend:websitePublishAppId` in `stacks/backend/Pulumi.prod.yaml` to the App's ID, and
     deploy. Until then, nothing reads the key and Directus publishes nothing.

MCP needs no manual step: `backend` writes its settings row ([backend.md](backend.md#mcp)). Connect a
client with `claude mcp add --transport http directus https://directus.<domain>/mcp`, then authorize
in the browser.

> **License:** Directus 12's unlicensed Core tier refuses every permission with a relational filter
> (`403 custom_permission_rules_enabled is a restricted resource`), and the roles depend on them. CYC
> holds a license through Directus's [Open Innovation Grant](https://directus.com/oig): free for a
> nonprofit of its size, valid one year, and renewable. `stacks/backend/cluster.ts` passes it to
> Directus as `LICENSE_KEY`. [backend.md](backend.md#never-destroy-it) says what spends an activation.

## 7. Groups Administrator role for gsuite-sync

`gsuite-sync` writes group membership and settings as itself. It holds the Groups Administrator
role directly, rather than impersonating an admin through domain-wide delegation.

- [ ] As a Workspace super-admin, open Admin console → Account → Admin roles → **Groups Admin** →
      Assign service accounts, and add `gsuite-sync@cyc-admin-scripts.iam.gserviceaccount.com`.
- [ ] Before the first real run, confirm with `gsuite-sync --dry-run` against one throwaway group
      that the Groups Settings API also accepts this credential. Google's announcement of
      role-assignable service accounts covers the Directory API and says nothing about Groups
      Settings. If it 403s, drop the settings pass rather than adding delegation for it.

## 8. Authentik (`login.<domain>`)

The `authentik` stack deploys Authentik and configures its flows, sources, and applications. It
sends sign-in mail through the relay in §4.

- [x] In the Google Cloud console, an OAuth consent screen set to **External**, so families'
      personal Google accounts can sign in.
- [x] An OAuth 2.0 Client ID, type **Web application**, with the redirect URI
      `https://login.cycsail.team/source/oauth/callback/google/`. Its ID and secret go in
      `google-oauth-client-id` and `google-oauth-client-secret` (§5).
- [ ] Remove the retired redirect URIs `https://cycsail.team/oauth2/callback` and
      `https://directus.cycsail.team/auth/login/google/callback` from that client.

If Authentik's own sign-in is ever unreachable, sign in as `akadmin` with the password in
`authentik-bootstrap-password`:

```sh
gcloud secrets versions access latest --secret authentik-bootstrap-password --project cyc-admin-scripts
```

## 9. Delegate `cyccommunitysailing.org` to Cloud DNS

The website's domain is registered at Porkbun, which also serves its records. The `infra` stack's
external zone holds a copy of them (`stacks/infra/external-records.ts`), so switching name servers
changes no answer (#150). Mail is what breaks if a record is missing, so do this off-season, and not
during a newsletter send.

1. [ ] Apply prod `infra` with the records, then compare the zone with Porkbun. It queries both for
       every record name the zone declares and the common ones it might lack, and exits 1 on any
       difference the switch would lose or change. A record only Porkbun has goes into
       `external-records.ts` before you go on. A record only the zone has, such as Listmonk's `mail.`,
       is listed but doesn't fail it.

   ```sh
   mise run compare-dns
   ```

2. [ ] In Porkbun's DNS records for the domain, lower each record's TTL to 300 seconds, then wait
       out the old TTL (10 minutes). A wrong answer after the switch is then cached for only 5 minutes.
       The script doesn't compare TTLs.
3. [ ] Check DNSSEC is off at Porkbun: `host -t DS cyccommunitysailing.org` finds no record. Porkbun
       would sign with keys Cloud DNS doesn't hold, so a DS record left in place breaks the domain.
4. [ ] Run `mise run compare-dns` once more, then, at Porkbun, replace the domain's authoritative
       name servers with the zone's:

   ```sh
   pulumi stack output nameServers --cwd stacks/infra --stack prod
   ```

5. [ ] Check the switch. The `.org` registry serves the new name servers within minutes, but
       resolvers may keep the old ones for up to 2 days (their TTL is 86400). Both answer the same.

   - `host -t NS cyccommunitysailing.org` lists `ns-cloud-*.googledomains.com`.
   - `mise run compare-dns` now compares the zone with itself, so also ask public resolvers:
     `host -t MX cyccommunitysailing.org 8.8.8.8`, and the same at `1.1.1.1`.
   - Mail from outside reaches a Workspace inbox, and mail sent out shows `spf=pass`,
     `dkim=pass` (selector `dkim`) and `dmarc=pass` in its headers at the recipient.
   - The website loads at the bare domain and at `www`.

6. [ ] Leave Porkbun's records in place for at least 2 days. To roll back, put Porkbun's name servers
       back.

Google's DKIM needs no step of its own: Workspace already signs with selector `dkim`, and its
`dkim._domainkey` key is in `external-records.ts` with the rest (#210). To rotate it, generate a new
key in the Admin console under **Apps → Google Workspace → Gmail → Authenticate email** with a new
selector, add that TXT record to `external-records.ts`, deploy, then press **Start authentication**.

From then on, the domain's records change only in `external-records.ts`, never at Porkbun.

## 10. The backups project

`bootstrap` makes `csc-backups` and everything in it ([backups.md](backups.md)). Making a project under
the organization needs more than project Owner.

1. [ ] The person who applies `bootstrap` holds **Project Creator** on the organization and **Billing
       Account User** on the billing account `cyc-admin-scripts` uses. Check with:

   ```sh
   gcloud organizations get-iam-policy <ORG_ID> --flatten=bindings --filter="bindings.members:user:<deployer-email>" --format="value(bindings.role)"
   ```

   An organization admin grants what's missing in the
   [IAM console](https://console.cloud.google.com/iam-admin/iam), at the organization.

2. [ ] Check prod's Cloud SQL instance and the buckets `bootstrap` copies exist, which only a rebuild
       lacks ([backups.md](backups.md#if-the-main-project-is-lost)). Then `mise run preview-bootstrap`,
       and `mise run deploy-bootstrap`. It also gives deploy-runner the
       role the `infra` stack's uptime checks need, so apply `infra` after it.
3. [ ] After the next run (10:00 or 22:00 UTC), check both buckets have copies, then run the first drill,
       `mise run restore-drill`, and paste its result in cyc-seattle/platform#170.

## 11. The shared inbox (`inbox.<domain>`)

[inbox.md](inbox.md) describes what the `inbox` stack deploys. These steps come in order.

1. [ ] **Create the stacks.** Each Pulumi stack must exist before the first deploy, which never
       creates one. A deployer runs, from the repo root:

   ```sh
   mise exec -- pulumi stack init prod --cwd stacks/inbox --secrets-provider gcpkms://projects/cyc-admin-scripts/locations/us-west1/keyRings/pulumi/cryptoKeys/state-prod
   ```

   It adds an `encryptedkey` line to `Pulumi.prod.yaml`. Commit it.

2. [ ] **Make the mailbox user**, as a Workspace super-admin, in the Admin console:
   1. Billing → Subscriptions: check it's Google Workspace for Nonprofits, so a new user is free.
   2. Directory → Users → Add new user: `inbox@cyccommunitysailing.org`, named Inbox FreeScout. Let
      Google make the password. Nobody signs in to it but to connect FreeScout in step 6.
   3. Directory → Groups → info@ → Members → Add members: `inbox@`, delivery "Each email".
   4. In the info@ group's settings, check that anyone can post and that moderation holds nothing.
      Held mail never reaches inbox@.
   5. Apps → Google Workspace → Gmail → End User Access → IMAP access: on, for inbox@'s
      organizational unit.

3. [ ] **Make the Google sign-in for the mailbox**, in the Cloud console for `cyc-admin-scripts`:
   1. The Gmail API is enabled by the `infra` stack.
   2. Credentials → Create credentials → OAuth client ID → Web application, named
      `FreeScout inbox`, with the authorized redirect URI `https://inbox.cycsail.team/mailbox/oauth`.
   3. The consent screen is External, for families' Google sign-in (§8), so Google treats the mail
      scope as unverified. In the Admin console, Security → Access and data control → API controls →
      Manage third-party app access → Configure new app: paste the client ID, and choose Trusted.
   4. Keep the client ID and secret for step 6. FreeScout keeps them, encrypted, in its database.

4. [ ] **Buy the modules**, at freescout.net: OAuth & Social Login ($8) and API & Webhooks
       ($12.99). A licence covers one instance. Keep the keys for a rebuild, in the two secrets the `inbox`
       stack makes. Run these in your own terminal, so the key isn't echoed anywhere else:

   ```sh
   printf %s '<key>' | gcloud secrets versions add inbox-oauth-licence --data-file=- --project cyc-admin-scripts
   printf %s '<key>' | gcloud secrets versions add inbox-api-licence --data-file=- --project cyc-admin-scripts
   ```

5. [ ] **Install the modules**, once prod is deployed. Sign in at `/login` as the
       break-glass admin, `inbox:adminEmail`, with its password:
       `gcloud secrets versions access latest --secret inbox-admin-password --project cyc-admin-scripts`.
       Then:
   1. Manage → Modules: paste each licence key, then Install, then Activate.
   2. Manage → Settings → OAuth: add a provider named Sign in, with Authentik's URLs
      (`https://login.<domain>/application/o/authorize/`, `.../token/`, and `.../userinfo/`), the
      scopes `openid email profile`, and the `inbox` stack's `oidcClientId` and `oidcClientSecret`
      outputs (`pulumi stack output --show-secrets --cwd stacks/inbox`). Turn on creating users
      automatically. Leave Force OAuth Login off until signing in through Authentik works.
   3. Sign out, sign in through Authentik, then turn on Force OAuth Login. If sign-in through
      Authentik ever breaks after that, [inbox.md](inbox.md#signing-in) has the command that turns
      it off again.

6. [ ] **Connect info@**, in prod's FreeScout: Manage → Mailboxes → New mailbox, with the email
       `info@cyccommunitysailing.org` and the name CYC Community Sailing Center. Then, in its
       Connection Settings:
   - Fetching Emails: IMAP, `imap.gmail.com`, port 993, SSL, the client ID from step 3 as the
     username and its secret as the password, folder INBOX. Reset inbox@'s password in the Admin
     console, sign in to Google as inbox@ in a private window, then click Connect, and allow
     FreeScout. Connecting while signed in as anyone else fails with "Invalid credentials". Sign out
     after.
   - Sending Emails: SMTP, `smtp-relay.gmail.com`, port 587, TLS, with no username.

7. [ ] **Test it both ways**: email info@ from a personal address, check it arrives, reply from
       FreeScout, check the reply comes from info@ with `spf=pass` and `dmarc=pass` in its headers,
       answer it, and check the answer joins the conversation.

8. [ ] **Let people in**: in the Data Studio, under Access → Groups, make a group such as Office that
       gives the FreeScout Agent policy, and add each person to it. They need to have signed in to
       something once, so Authentik knows them.
       After their first sign-in to FreeScout, put them on the mailbox under Manage → Mailboxes →
       info@ → Permissions.

9. [ ] **Cut over**, once volunteers have used FreeScout side by side with the group for the trial:
   1. Note the info@ group's members and settings, in case you need to put it back.
   2. Admin console → Directory → Groups → info@ → Delete group. Google frees the address once the
      group is gone, which can take a few minutes.
   3. Directory → Users → inbox@ → User information → Alternate email addresses (email aliases) →
      add `info`. Mail to info@ now lands in inbox@ directly.
   4. Email info@ again, and check it arrives in FreeScout and a reply still goes out from info@.

## 12. The newsletter: AWS, SES, and Listmonk

Listmonk sends the newsletter through Amazon SES ([newsletter.md](newsletter.md)). Do these in order. Apply
`bootstrap` and `infra` from the branch that adds them, as for any new output.

1. [ ] **The AWS account.** CSC's own, with a Google Group, such as `aws@<external domain>`, as its root email:
       the maintainer and one other board member are members, and anyone on the web may post to it. Sign up at
       <https://signin.aws.amazon.com/signup?request_type=register> as a Business, with CSC's card, on the free
       Basic support plan.
2. [ ] **Lock down root.** Under **Security credentials**, add two MFA devices, one held by the other board member.
       Never make an access key for root.
3. [ ] **A login for the maintainer.** **IAM → Users → Create user**, with console access and
       `AdministratorAccess`, then add MFA to it. Use it, not root, from now on.
4. [ ] **Billing alerts.** As root, **Account → IAM user and role access to Billing information → Activate**.
       Then **Budgets → Create budget → Monthly cost budget** for a few dollars, emailing the Google Group, and
       turn on **Receive AWS Free Tier alerts** under **Billing preferences**.
5. [ ] **SES's plan.** In **US West (Oregon) us-west-2**, **Amazon SES → Account dashboard**: if it shows
       **Essentials**, switch to **pay as you go**. Neither has a monthly fee.
6. [ ] **The role Pulumi uses.** Get `deploy-runner`'s unique ID:

   ```sh
   gcloud iam service-accounts describe deploy-runner@<project>.iam.gserviceaccount.com --format='value(uniqueId)'
   ```

   **IAM → Roles → Create role → Custom trust policy**, with `<UNIQUE_ID>` filled in:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": { "Federated": "accounts.google.com" },
         "Action": "sts:AssumeRoleWithWebIdentity",
         "Condition": {
           "StringEquals": {
             "accounts.google.com:aud": "<UNIQUE_ID>",
             "accounts.google.com:sub": "<UNIQUE_ID>",
             "accounts.google.com:oaud": "sts.amazonaws.com"
           }
         }
       }
     ]
   }
   ```

   Name it `pulumi-deploy-runner`, with no managed policies. Then **Add permissions → Create inline policy →
   JSON**, with `<ACCOUNT_ID>` filled in, named `ses-and-listmonk-smtp`:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "Ses",
         "Effect": "Allow",
         "Action": "ses:*",
         "Resource": "*",
         "Condition": { "StringEquals": { "aws:RequestedRegion": "us-west-2" } }
       },
       {
         "Sid": "FeedbackTopic",
         "Effect": "Allow",
         "Action": "sns:*",
         "Resource": "arn:aws:sns:us-west-2:<ACCOUNT_ID>:ses-feedback"
       },
       {
         "Sid": "SmtpUser",
         "Effect": "Allow",
         "Action": [
           "iam:GetUser",
           "iam:CreateUser",
           "iam:DeleteUser",
           "iam:TagUser",
           "iam:UntagUser",
           "iam:ListGroupsForUser",
           "iam:ListUserPolicies",
           "iam:ListAttachedUserPolicies",
           "iam:GetUserPolicy",
           "iam:PutUserPolicy",
           "iam:DeleteUserPolicy",
           "iam:CreateAccessKey",
           "iam:DeleteAccessKey",
           "iam:ListAccessKeys",
           "iam:UpdateAccessKey"
         ],
         "Resource": "arn:aws:iam::<ACCOUNT_ID>:user/listmonk-smtp"
       }
     ]
   }
   ```

7. [ ] **`bootstrap`**: `mise run preview-bootstrap`, then `mise run deploy-bootstrap`. It lets deploy-runner make its
       own ID token, which is all the role trusts, and makes Listmonk's pictures bucket and its key.
8. [ ] **`infra`**: set `infra:awsRoleArn` in `stacks/infra/Pulumi.prod.yaml` to the role's ARN, in a PR. Its prod
       deploy verifies the domain in SES and adds the DKIM and `bounce.` records. **Amazon SES → Identities** shows
       the domain verified within the hour.
9. [ ] **Leave SES's sandbox.** **Amazon SES → Account dashboard → Request production access**: Marketing, the
       website's address, and how signups are confirmed and bounces handled. AWS answers within 4 days.
10. [ ] **Listmonk's stacks**, as for the inbox's (§11 step 1), with `--cwd stacks/listmonk`, before the PR that
        adds them merges. Commit the `encryptedkey` line it adds.
11. [ ] **Send through SES.** Once SES is out of its test mode, set `listmonk:ses: true` in
        `stacks/listmonk/Pulumi.prod.yaml`, and once `bootstrap` has made the pictures bucket,
        `listmonk:mediaBucket: true`. Until then prod sends its confirmations through the Workspace relay, and keeps
        pictures in the pod.
12. [ ] **Bounces back to Listmonk.** Once `https://mail.<external domain>/health` answers, set
        `infra:listmonkFeedback: true` in a PR. Listmonk confirms SNS's subscription itself:
        **Amazon SNS → Subscriptions** shows it confirmed.
13. [ ] **Listmonk's look.** Signed in as `admin` (`pulumi stack output adminPassword --show-secrets` in
        `stacks/listmonk`), set the logo, colors, and the confirmation email's words under **Settings →
        Appearance** and **Campaigns → Templates**. Settings that live in code are written again at each start.

## 13. The monthly budget

`bootstrap` sets a $150 monthly budget on the project's billing account (#171). Its emails go to the
account's Billing Account Administrators and Users.

- [ ] A Billing Account Administrator grants whoever applies `bootstrap` **Billing Account Costs Manager**
      (`roles/billing.costsManager`) on the billing account, under **Billing → Account management**. It
      manages budgets and reads costs, and can't change payment or link projects.

## 14. Long gcloud sessions for deployers

Google makes everyone sign in again every 16 hours. An Access Context Manager binding exempts the Cloud SDK (`gcloud`
and Application Default Credentials) and the Cloud console from that for one group's members, so a deploy or a long
script isn't cut off part way. [Google's guide](https://docs.cloud.google.com/access-context-manager/docs/session-controls-for-reauthentication)
explains the settings.

- [x] As an Access Context Manager admin on the org, bind a group with this file:

```yaml
scopedAccessSettings:
  - scope:
      clientScope:
        restrictedClientApplication:
          name: Google Cloud SDK
    activeSettings:
      sessionSettings:
        sessionLength: 0s
        sessionLengthEnabled: false
  - scope:
      clientScope:
        restrictedClientApplication:
          name: Cloud Console
    activeSettings:
      sessionSettings:
        sessionLength: 0s
        sessionLengthEnabled: false
```

```sh
# The group key is the group's id, the last part of its name: groups/<id>.
gcloud identity groups describe <group email> --format='value(name)'
gcloud access-context-manager cloud-bindings create --organization=<ORG_ID> --group-key=<id> --binding-file=<file>
```

## 15. Move the website off Wix

The public website moves from Wix to the `csc-website` Firebase Hosting site (#211). Do this after
section 9, once the domain answers from Cloud DNS, and after the maintainer approves the new site at
<https://csc-website.web.app>. The `infra` stack adds the bare domain and `www` to the site
(`stacks/infra/website.ts`), and `www` redirects to the bare domain. Adding them changes no record:
each step below that does is a PR to `stacks/infra/external-records.ts`, deployed like any other.

### Before anything changes: export from Wix

1. [ ] In the Wix dashboard, export each form's submissions to CSV (**Forms & Submissions**, then each
       form's **Export**), every contact (**Contacts → Export**), and the newsletter's subscribers
       (**Marketing → Email Marketing → Contacts**, filtered to subscribers). Put the files in the
       club's shared drive, not in a repo: they hold people's details.
2. [ ] Check that every Wix CMS collection's items and every picture in the Wix media manager are in
       Directus. Note anything missing in #211, and load it before you go on.
3. [ ] Note the Wix plan's renewal date, under **Settings → Billing & Payments**. The plan is cancelled
       before it renews, so the cutover leaves at least two weeks before it.

### Verify the domains ahead of the switch

The domains can prove ownership and get their certificate before any visitor reaches Firebase, so
the switch itself has no downtime.

4. [ ] Read what Hosting asks for. The stack's `websiteDnsUpdates` output is only as fresh as the last
       refresh, and is empty right after the domains are created, so ask Hosting's API. It only reads:

   ```sh
   mise exec -- bash -c 'curl -s -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "x-goog-user-project: cyc-admin-scripts" https://firebasehosting.googleapis.com/v1beta1/projects/cyc-admin-scripts/sites/csc-website/customDomains'
   ```

   Each domain's `requiredDnsUpdates.desired` lists the records Hosting wants, and
   `cert.verification.dns.desired` the ACME challenge for its certificate. Hosting deletes a domain whose
   ownership it hasn't seen within 30 days, and a refreshed apply adds it back with a new challenge.

5. [ ] Add only the TXT records to `external-records.ts`: the bare domain's `hosting-site=csc-website`
       ownership string, in the apex TXT record beside the SPF and verification strings, and each
       ACME challenge. Cloud DNS holds one record set per name and type, so merge into an existing one
       rather than adding a second. Leave the A and `www` CNAME on Wix. Deploy.
6. [ ] Wait until both domains show `ownershipState` `OWNERSHIP_ACTIVE` and a cert with state
       `CERT_ACTIVE`, re-reading the output above after an `infra` deploy or a refresh. It can take a
       few hours. Firebase's console (**Hosting → csc-website → Custom domains**) shows the same.

### The switch

7. [ ] Lower the web records' TTL to 300 in `external-records.ts`, deploy, and wait out the old TTL
       (10 minutes), so a rollback takes effect within 5 minutes.
8. [ ] Replace the bare domain's Wix A record and the `www` CNAME with the records step 4 lists for
       each, deploy, and remove `redirect: true` from the bare domain's check in
       `stacks/infra/uptime.ts`, since it now answers 200. Both domains reach `HOST_ACTIVE`.
9. [ ] Check the real domain:
   - `https://cyccommunitysailing.org` serves the new site with a valid certificate, and
     `https://www.cyccommunitysailing.org/<any path>` answers 301 to the same path on the bare domain.
   - Every page in `https://cyccommunitysailing.org/sitemap-index.xml` loads.
   - Every old Wix address in csc-website's `firebase.json` redirects where it should.
   - A form submits, and its mail arrives.
   - The Logs Explorer query **Website: addresses that aren't found** ([website.md](website.md#errors))
     shows no Wix address that needs a redirect.
10. [ ] In [Google Search Console](https://search.google.com/search-console), for the
        `cyccommunitysailing.org` domain property, submit `https://cyccommunitysailing.org/sitemap-index.xml`
        and remove Wix's old sitemap.
11. [ ] To roll back, put the Wix A record and `www` CNAME back in `external-records.ts` and deploy.
        Keep the Wix plan until step 13.

### After the switch

12. [ ] For two weeks, check Search Console's **Pages** report and the website-errors alert. Each old
        address that 404s gets a redirect in csc-website's `firebase.json`.
13. [ ] Cancel the Wix plan before it renews, and turn off its auto-renew. Keep the domain at Porkbun;
        Wix never held it. Close #211.

## 16. The Monitoring page

Sail Team's Monitoring page reads the website's errors, uptime and visits ([website.md](website.md#the-monitoring-page)).

1. [ ] **`bootstrap`**: `mise run preview-bootstrap`, then `mise run deploy-bootstrap`. It makes `website-monitor`, its
       grants, and the log bucket it reads.
2. [ ] Make `website-monitor@cyc-admin-scripts.iam.gserviceaccount.com` a **Viewer** of the website's Google Analytics
       property, and no other. The page finds the property by itself. Google Analytics' own form refuses a new service
       account ("This email doesn't match a Google Account"), so use Google's
       [accessBindings.create](https://developers.google.com/analytics/devguides/config/admin/v1/rest/v1alpha/properties.accessBindings/create)
       form, signed in as an Analytics admin:

       - `parent`: `properties/<the Property ID>`, from **Admin**, then **Property details**
       - The request body:

         ```json
         {
           "user": "website-monitor@cyc-admin-scripts.iam.gserviceaccount.com",
           "roles": ["predefinedRoles/viewer"]
         }
         ```

## 17. Claude's read-only access

Claude's cloud sessions read prod's logs and status as `claude-reader` (`stacks/bootstrap/claude-reader.ts`), so they
can debug without a person running `gcloud` for them. The environment's proxy holds the key and adds a token to each
request. No session sees the key, but every session in that environment can use it.

1. [ ] **`bootstrap`**: `mise run preview-bootstrap`, then `mise run deploy-bootstrap`. It makes `claude-reader`, its
       roles, and its key, in the secret `claude-reader-key`.
2. [ ] Copy the key. On Linux, use `wl-copy` or `xclip` for `pbcopy`:

       ```sh
       gcloud secrets versions access latest --secret claude-reader-key --project cyc-admin-scripts | pbcopy
       ```

3. [ ] In Claude's cloud environment settings, add a network secret:

       - **Type**: GCP access token (with Service Account Key)
       - **Key**: paste it
       - **Scopes**: empty
       - **Hosts**: `logging.googleapis.com`, `monitoring.googleapis.com`, `certificatemanager.googleapis.com`,
         `dns.googleapis.com`, `firebasehosting.googleapis.com`

To rotate the key, replace `gcp:serviceaccount/key:Key::claude-reader` in `bootstrap`, then repeat steps 2 and 3. To end
the access, delete the key from `claude-reader.ts` and apply `bootstrap`, then delete the network secret.

## When you add a new manual step

If you add infrastructure that needs an out-of-band action, add it here.
