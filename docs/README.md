# CYC platform docs

How CYC's shared Google Cloud platform is built and run, for anyone who works on it. The
[README](../README.md) lists the stacks and how to set up a checkout.

## Platform

- [Architecture](architecture.md): where things run, and why
- [The backend stack](backend.md): Directus, its schema, and what deploys it
- [Who can do what](access.md): roles, policies, and the query guard
- [The syncs](syncs.md): clubspot-sync and gsuite-sync
- [Backups and restores](backups.md): what's copied, the restore drill, and a real restore
- [The public website's content](website.md)
- [The shared inbox](inbox.md): FreeScout, for info@
- [The newsletter and the website's forms](newsletter.md): Listmonk, Amazon SES, and the contact form
- [Manual setup steps](manual-setup.md): what Pulumi can't do
- [Running prod](ops.md): scripts on prod data, the Directus pod, a stuck deploy, and sign-in page previews
- [Integration tests](testing.md): the throwaway stack in CI that every scenario runs on

## Data model

- [Calendar: schema](calendar-schema.md): calendars of regional regattas, holidays and school days off, and their events
- [CRM: schema and permission model](crm-schema.md)
- [Crew: schema](crew-schema.md): volunteers and staff, their positions, terms, pay, and qualifications
- [HR: schema](hr-schema.md): staff roles and levels
- [Planning: schema](planning-schema.md)
- [Planning: engine](planning-engine.md): how a plan's numbers are calculated
- [Planning: glossary](glossary.md): one name for each of a plan's terms, and the names it retired

## Reference

- [Google Groups: how nested groups behave](google-groups-nesting.md)
