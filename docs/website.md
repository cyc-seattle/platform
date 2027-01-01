# The public website's content

The public website, cyccommunitysailing.org, is a static site in cyc-seattle/csc-website, built from
Directus (cyc-seattle/platform#150). Coding agents change its content through Directus's API and MCP, as an
admin, so every text field is Markdown. A person changes it with the Website Writer policy, but for programs' and
groups' pages, which take Catalog Writer, and sees it with Website Reader ([access.md](access.md#policies)).

Before you write or change any text visitors read, including a program's or group's summary and page, follow the
website's [content style guide](https://github.com/cyc-seattle/csc-website/blob/main/docs/content-style.md). Above
all, never type a date, time or price into text: the site shows them from the catalog.

## The collections

`schemas/website.yaml` holds them, in the Data Studio's Website folder:

| Collection                                    | Holds                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `website_settings`                            | One row: the menu, the footer's contact details and social links, the logo, and an announcement banner |
| `website_pages`, `website_page_sections`      | The fixed pages, by slug, and the blocks below a page's body                                           |
| `website_faq_topics`, `website_faqs`          | Sets of questions, one question per row                                                                |
| `website_crew_sections`                       | The lists on Our Crew                                                                                  |
| `website_crew`                                | Who's on each list on Our Crew and each program group's page                                           |
| `website_policies`, `website_policy_versions` | Policies and their dated versions. The site shows the latest version that has taken effect             |
| `website_sponsor_levels`, `website_sponsors`  | Sponsorship levels, in cents, and sponsors                                                             |
| `website_addresses`                           | Every address the website is known by ([Known addresses](#known-addresses))                            |

The rest are the join tables behind the sorted lists. A program's or a program group's page is fields
on the catalog's row, declared in `schemas/website.yaml` ([Program and group pages](#program-and-group-pages)). Pictures are files in the Website folder, which
the `cyc0007` migration makes with a fixed ID. Directus keeps files in the environment's Cloud
Storage bucket ([backend.md](backend.md)).

The site's crew come from Crew ([crew-schema.md](crew-schema.md)). Staff put each crew member on the lists that
show them, in `website_crew` ([cyc-seattle/platform#464](https://github.com/cyc-seattle/platform/issues/464)):
a list on Our Crew, such as the doublehanded coaches, or a program group's page, since a camp's instructors
aren't a race team's coaches. Each row is on one list, and a crew member is on a list once. A crew member is on
the website while they're on a list, and a list shows them, by name, while they hold a position, titled by the
positions they hold. A group's Meet Our Crew shows the crew on it or, when it has none, those of the nearest
group above it that has some. A program's page shows its group's. The build reads a crew member's bio, photo, and first and last
name, and shows the first name alone unless staff chose to show their full name
([crew-schema.md](crew-schema.md)). It reads nothing else about them in the CRM.

## Program and group pages

A program's page and a program group's are fields on the catalog's `programs` and `program_groups`, in
their Website section (cyc-seattle/platform#404): an address, a summary for the card, a card picture, a
banner, text above and below what's in it, a testimonial, a gallery, FAQ topics, and, for a group, its crew. A page
exists only when its address, `website_slug`, is set. Its title is the row's name. A group's page is at
`/<slug>`, beside the fixed pages, and a program's at `/program/<slug>`. Directus can't check a group's
address against a fixed page's, so the site's build fails when two collide.

Program groups form a tree ([planning-schema.md](planning-schema.md#terms)): Summer Camps holds Youth
Sailing, which holds its programs. The home page shows a card for each top-level group that has a page,
isn't archived, and has a program somewhere below it, in the order of its `sort`. A group's page shows the
groups and programs in it, each by its card, in the order of their `sort`. A group's ages are never
stored: the site works them out from its programs. Directus can't stop a group being in itself, so the
site's build refuses a cycle.

A program's page shows what's on sale of it, from the catalog (cyc-seattle/platform#332). An offering is on sale when it
isn't archived, its program isn't either, and its session is in a Clubspot camp that isn't archived. The build reads each one's
session (its name and dates, such as Week 8, Aug 10 – 14), price, capacity and confirmed count, and the session's Clubspot camp: its name, which heads
the dates, whether it's public, and its registration window and whether it takes registrations now. It reads each
offering's Clubspot class too, with the class's window and whether it takes registrations now, which clubspot-sync
works out every hour ([syncs.md](syncs.md)). The site offers to register only in a public camp, for a class that takes
registrations now, and says when a scheduled camp opens. It reads each offering's schedule, the days and times it meets each week
(`offering_schedule`), and each day it meets that isn't archived (`activities`)
(cyc-seattle/platform#395). An offering belongs to a product, and the build finds its program by the
program's `product_id`. It reads each program that isn't archived, its name, ages, sort, group and page, each group
that isn't archived, with its page, and which groups are race teams, and nothing else of the catalog: no
registration, no session's link to Clubspot, no race team's Google Group, and no program's money
([crm-schema.md](crm-schema.md#collections)).

The website's calendar shows our own sessions and the calendars marked on the website
(cyc-seattle/platform#124, [calendar-schema.md](calendar-schema.md)). For our own, the build reads each
upcoming day that isn't archived of every offering of a program with a page, or in a group with one, on sale or
not, so a race team's practices show too. An offering it reads isn't necessarily on sale: one is on sale only when its
session's Clubspot camp is set and isn't archived. For the rest, it reads each calendar on the website that
isn't archived, its events, cancelled ones included, which program groups follow it, so the calendar
can filter by group, and the names of its organization and its events' venues and boat classes.

The site's build reads them as the Website Build user ([access.md](access.md#the-website-build)).

## Publishing

The site is built ahead of time, so a content change shows only after a build. Prod's Directus starts
one itself: the `website-publish` hook (`stacks/backend/website-publish.cjs`) runs
cyc-seattle/csc-website's `publish` workflow after a row in a `website_*` collection, a crew member,
term, or position, or a file in the Website folder, is created, changed, sorted, or deleted. Of what's
on sale, it starts one when a program, offering, schedule row, day, session, Clubspot camp or class
comes or goes, or when a field the site reads changes, or the field that decides whether the site sees
the row: `archived_at`, or the camp's `archived`. A camp's sync bookkeeping, such as `synced_through`, publishes
nothing (`WEBSITE_CATALOG_READS` in `stacks/backend/policies.ts`). The calendars publish the same way
(`WEBSITE_CALENDAR_READS`): a calendar, event, followed group or event's boat class that comes or goes,
a field the site reads, or a calendar's `on_website` or `archived_at`. So the feed import, twice a day,
publishes when it changes an event. It waits until edits have stopped for 30
seconds, and no more than 5 minutes, so a burst of edits is one build. The workflow's nightly run
publishes anything a failed start missed, and a term that starts or ends that day.

The hook signs in to GitHub as a GitHub App installed only on csc-website, which can only start that
repo's workflows ([manual-setup.md](manual-setup.md#6-directus-directusdomain)).

Every 5 minutes, the hook also looks at how the workflow's latest runs ended, the nightly one included. GitHub emails
only whoever started a run, so nobody hears when one the App started fails. When a run fails, is still going after 30
minutes, or can't be started, the hook logs an error, and the `infra` stack's alert
(`stacks/infra/website-publish.ts`) emails the same people as every other alert. The live site keeps its last good
version until the next publish, unless the run failed at its last step, which checks the site once it's live.

## Known addresses

`website_addresses` lists every address people or programs may use to reach the website: its pages, its calendar feeds,
and its redirects, such as the old Wix addresses. People still have the old ones, from a search, a bookmark or a flyer,
and nothing on the site links to them, so nobody would notice one break.

Each build of the site publishes its own list at `/addresses.json`, with the time it was built. Every 5 minutes, the
`website-addresses` hook (`stacks/backend/website-addresses.cjs`) reads it, and a new time means the site was
published. The hook then updates the rows, and requests every address that isn't archived:

- A page or feed must load, or lead somewhere that does.
- A redirect must lead to its `target`, in one step or several. The query counts only if the target has one. A target on
  another site isn't requested, since that site may turn robots away.
- An address that dropped off the site gets a `gone_at`, and must still work, usually by a redirect.

An address that fails is requested again a minute later. If any still fails, the hook logs an error that names them, and
the `infra` stack's alert (`stacks/infra/website-addresses.ts`) emails the same people as every other alert. That
repeats after each publish, until the address works or someone sets **Archived** on its row.

A row whose source is `site` follows the site's list. One added by hand, such as a short link on a printed flyer or another
domain, keeps its address and target. A write to this collection doesn't publish the site, and the site's build can't
read it.

## Errors

Firebase Hosting writes each of the site's requests to Cloud Logging. The `infra` stack turns that on
(`stacks/infra/hosting-logging.ts`) and counts the responses with a status of 400 or more in the
`website-errors` metric, by path and status (cyc-seattle/platform#211). When one path answers more than 10
errors in an hour, the alert opens an incident. Our own checks don't count, since they have
their own alerts. The uptime check
([architecture.md](architecture.md#monitoring)) sees the site down, and this sees an address that's gone.

The Logs Explorer's shared query **Website: addresses that aren't found** lists every 404, by address and
the page that linked to it:
[open it in the Logs Explorer](https://console.cloud.google.com/logs/query;query=logName%3D%22projects%2Fcyc-admin-scripts%2Flogs%2Ffirebasehosting.googleapis.com%252Fwebrequests%22%0Aresource.type%3D%22firebase_domain%22%0Aresource.labels.site_name%3D%22csc-website%22%0AhttpRequest.status%3D404?project=cyc-admin-scripts).
Its **Log fields** pane counts them by `httpRequest.requestUrl`, the top addresses first. An old Wix
address there needs a redirect in cyc-seattle/csc-website's `firebase.json`.

Each page also reports what breaks in the visitor's browser: a script that fails, or something the security header
blocks. The report is a request for `/client-error.txt` with the error in its
query, so it lands in the same log. The `website-browser-errors` metric counts them by kind and page, and more than 2 on
one page in an hour open an incident. The shared query **Website: errors in visitors' browsers** shows each one's
message and source. Anyone can request that address, so a report is a hint to check, not proof.
Reports from crawlers, AI assistants and test browsers don't count. A file that doesn't load isn't reported at all,
since bots skip the pictures on purpose.

Nobody gets an email about these two kinds of incident, because nearly all come from bots. Claude reads them once a day, in
the maintainer's Claude project, and tells the maintainer there about a real problem or one it can't explain. So a real one
can wait a day. If that daily check goes away, give both policies in `stacks/infra/website-errors.ts` their
`notificationChannels` back. Every other alert still sends an email.

## The Monitoring page

Sail Team's Website section shows an admin, a Website Reader or a Website Writer the website's problems, visitors, referrers, landing pages, outgoing links and domains. Sail Team has
no server, so Directus's `monitoring` endpoint (`stacks/backend/monitoring.cjs`, at `/monitoring/website`) asks Google
when someone opens it. It stores nothing, and keeps an answer in memory for 5 minutes. A section Google doesn't answer
for is empty, and the rest still show.

| Section                                  | Comes from                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Problems                                 | The `website-problems` log bucket: failed requests and browser errors, for a year                          |
| Visitors                                 | Google Analytics, which counts a person once in any range                                                  |
| Referrers, landing pages, outgoing links | Google Analytics, by visit, so they add up. Its enhanced measurement records the outgoing links, by domain |
| Whether each domain works                | The uptime checks in `stacks/infra/uptime.ts`                                                              |
| When each domain renews                  | The domain's registry                                                                                      |

The last 4 weeks show visitors by day, and a longer range by week.

Problems lists a 404 only when a visitor saw the "not found" page. Nearly every 404 in the log is a bot's, so that page
reports itself, through `/client-error.txt`, once one of its pictures has loaded, which bots skip. That misses a visitor
with pictures off, and a file a program asks for, such as `calendar.ics`. The log keeps every 404 (above).

Problems also leaves out other errors at addresses only a bot looking for a way in asks for, such as `/wp-login.php`,
and what a bot's browser reports. A 404 in the list never sets off the browser errors alert.

The other domains, `backend:redirectDomains`, redirect to the website at Porkbun. Their visitors count only once each
one's redirect goes to `https://cyccommunitysailing.org/?utm_source=<the domain>`, which Google Analytics reads as where
the visit came from.

Directus's pod reads all this as `website-monitor`, which `stacks/bootstrap/monitoring.ts` makes. It can read that one
log bucket, the project's metrics, and the Google Analytics property it's a Viewer of
([manual-setup.md](manual-setup.md#16-the-monitoring-page)).

## Loading the proof of concept

The proof of concept copied Wix's content into JSON and pictures. `mise run load-website` loads it
into a Directus, by hand. No deploy runs it.

```sh
DIRECTUS_URL=https://directus.<domain> DIRECTUS_TOKEN=<an admin's static token> \
  mise run load-website -- <path to the proof of concept>
```

It asks you to type the Directus's host before it writes. Each row's ID comes from what the row is,
and a picture is uploaded only if the Website folder has no file of its name, so a second run adds
nothing. A picture an earlier run uploaded with no type, which Directus serves as
`application/octet-stream`, is uploaded again over itself, keeping its ID.

It also puts every row and list back as the proof of concept has them, so after agents start
editing the content, running it again undoes their edits.
