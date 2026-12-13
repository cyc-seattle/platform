---
tags: [architecture, planning, directus]
---

## Planning: schema

Entity-relationship diagrams for the program planning and financial model app. `schemas/core.yaml` declares the `core` catalog, `schemas/hr.yaml` the [staff levels](hr-schema.md) in it, and `schemas/directory.yaml` the organizations it belongs to. `schemas/planning.yaml` declares Financial Plans, the plans they hold, every row a plan holds, and the date each Financial Plan is active from. Baselines and actuals are designed here, but not built yet.

A Financial Plan holds what planners enter, and the results the [planning engine](planning-engine.md) calculates from it ([A Financial Plan's results](#a-financial-plans-results)). A draft's are worked out again a moment after each change to it. A frozen one's are worked out when it's frozen, and a checkpoint's when it's saved, and never change.

### Terms

- **Product:** a lasting thing CYC sells, such as J-Pod, boat charters or storage leasing. Products live in the new `core` domain.
- **Program:** a product of kind `program`, such as J-Pod. Each application groups programs its own way: the website by category, Google Workspace by Group. A program's `color` is its color on calendars and charts in every app: `programColor()` in `@cyc-seattle/platform/planning` gives the one a Catalog Writer set, or else one of `PROGRAM_PALETTE`'s twelve, picked by its id, so it stays the same everywhere. Its `boat_classes` are the classes its sailors can sail, such as FJs and 420s for K Pod, which a Catalog Writer sets; the boat checks let one stand in for another (cyc-seattle/platform#313).
- **Program group:** programs that go together, such as Youth Sailing or Opti Race Team, and last from year to year. Groups form a tree: each is in one group at most (`parent_id`), as J Pod is in Doublehanded Race Team, and that in Junior Race Teams. A top-level group, such as Summer Camps, is a card on the website's home page. A program is in one group at most, at any level. The tree is what families see; program areas are how the programs are planned and booked, and the two needn't match. A group of kind `race_team` is a **race team**, with a `race_teams` row, per `AGENTS.md`'s subtype pattern: its Google Group and its Crew terms, such as its Parent Coordinators. Everyone signed up for a race team's programs is on its roster ([access.md](access.md#roles)) (cyc-seattle/platform#404).
- **Program area:** one part of the organization's programs, such as Summer or Singlehanded, with one revenue account. People hold Crew terms in it, such as its Director ([crew-schema.md](crew-schema.md)), and its directors plan it. Every program belongs to one. Areas are the program services the organization reports in Part III of Form 990. Merchandise, storage and charters belong to none.
- **Offering:** a product sold for a period, such as J-Pod Fall 2027 or Guppies summer week 3. A program offering is one Clubspot session × class, the unit Clubspot caps enrollment on.
- **Activity:** one dated, timed event that uses coaches, boats or other resources, such as a practice, a regatta day or a travel day. The planner, or a scheduling tool, enters each one.
- **Activity block:** offerings whose activities share coaches and boats on certain days, set up by the planner. For example, J-Pod and K-Pod on Wednesdays.
- **Cost center:** what a money line is charged to: an offering, a product or a program area (each divided among its offerings), an indirect cost pool (Management and general, program admin), Fundraising, or the organization. Fundraising bears what the organization spends to raise money, which is never charged to programs. The organization bears no cost: it holds only revenue no program earns, such as donations, so the database refuses a cost on it. [The glossary](glossary.md) names the rest.
- **Bonus owner:** a role, such as a program area's director. It earns a bonus on each of a set of programs, at a bonus rate and a shared cost rate set for each one. Every bonus is in the Operations Plan.
- **Catalog offering:** what CSC sells, kept in the catalog: one program in one session, such as Guppies week 3 of summer 2027, with its price and how many sailors it takes. Its session gives its name, dates and Clubspot camp. A plan offering's actual is a catalog offering, which Sync from plan makes once the plan is frozen ([cyc-seattle/platform#430](https://github.com/cyc-seattle/platform/issues/430)). Clubspot's camps are built from the catalog offerings.
- **Session:** what a family signs up for, with its dates, such as Week 8, Fall or Weekends only. It's one to one with a Clubspot session, choices of days included, and is sold in one Clubspot camp, the one its Clubspot session is in once it's linked. A session planned before its camp exists has none until staff move it in. Each offering is one program in one session ([cyc-seattle/platform#430](https://github.com/cyc-seattle/platform/issues/430)).
- **Term:** a part of a year, such as Spring, or the whole year, with its first and last day. It reads "2026 Spring", or "2026" for the year term, which has no name. A winter from December 2026 into 2027 is "2026 Winter". Terms are the same for every program. A year's terms are set in its Operations Plan, and Sync from plan makes the catalog's from the plan in force. Every offering is in one term, in the plan and in the catalog ([cyc-seattle/platform#457](https://github.com/cyc-seattle/platform/issues/457)).
- **Activity block** (catalog): catalog activities on one day that share their coaches and boats, such as the doublehanded teams' Tuesday practice. The plan's blocks are their own rows; the sync will make the catalog's from them.
- **Plan** (`plans`): one part of a Financial Plan, with every row it holds. A **Program Plan** holds one program area's offerings for the year. The **Operations Plan** holds what the areas share, the charges set as a share of revenue, and the products in no area: merchandise, storage and charters.
- **Financial Plan** (`financial_plans`): the organization's plan for a year: one Operations Plan and a Program Plan for any of the program areas, with the P&L they make together. Planners change its plans while it's a draft. Freezing it keeps it, and its plans, from changing, apart from its name, its note, its date and whether it's archived. A new one starts as a copy of its parent, so two started from the same parent are options to compare, like branches in git.
  - The Financial Plan **in force** on a day is the one for its organization and year with the latest `effective_from` on or before that day: the plan being run, which tracking compares with what happened.

### Diagram conventions

Every row of a plan also has an `id` and a `plan_id`. A row names another row by its `id`, in the same Financial Plan: a Program Plan's offering names its term in the Operations Plan by `term_id`, for example ([cyc-seattle/platform#395](https://github.com/cyc-seattle/platform/issues/395)). The diagrams below leave these out except where they matter.

Arrays are shown as `json`.

A cost center names an offering, a pool, a product or a program area by its `id`, with `cost_center_type` saying which, so it isn't a database foreign key. Fundraising and the organization name no row.

### `core` catalog

```mermaid
erDiagram
    accounts |o--o{ products : "revenue account, outside an area"
    program_areas |o--o{ products : "area of"
    accounts ||--o{ program_areas : "revenue account"
    qualifications ||--o{ qualification_covers : covers
    qualifications ||--o{ qualification_covers : "covered by"
    accounts |o--o{ accounts : "parent, contra"
    products ||--o| programs : "program subtype"
    program_groups |o--o{ programs : "group of"
    program_groups ||--o| race_teams : "race team subtype"
    program_groups |o--o{ program_groups : "part of"
    products ||--o{ offerings : "offerings of"
    clubspot_camps |o--o{ sessions : "sold in"
    sessions ||--o{ offerings : "program in"
    terms |o--o{ offerings : "in"
    offerings ||--o{ offering_schedule : "meets weekly"
    offerings ||--o{ activities : "meets on"
    activity_blocks |o--o{ activities : "share coaches and boats"
    programs ||--o{ program_boat_classes : sails
    boat_classes ||--o{ program_boat_classes : "sailed by"
    assets ||--o| boats : "boat subtype"
    boat_classes ||--o{ boats : "class of"
    accounts |o--o{ boat_classes : "upkeep booked to"
    storage_areas |o--o{ assets : "kept in"
    organizations ||--o{ organization_cost_accounts : "calculated costs go to"
    accounts ||--o{ organization_cost_accounts : "booked to"
    form_990_lines |o--o{ accounts : "reported on"
    form_990_lines |o--o{ form_990_lines : "part of"

    products {
        uuid id PK
        string name
        string kind "program|charter|storage_lease|merchandise|event_hosting|other"
        uuid revenue_account_id FK "for a product in no area"
        uuid program_area_id FK "every program has one"
    }
    program_areas {
        uuid id PK
        string name
        uuid revenue_account_id FK "required"
    }
    accounts {
        uuid id PK
        string number
        string name
        string type "revenue|expense|asset|liability|net_assets"
        uuid form_990_line_id FK
        string default_function "program|management|fundraising"
        uuid parent_id FK
        uuid contra_account_id FK
        boolean retired
        boolean included_in_mtdc "its costs count in MTDC"
    }
    form_990_lines {
        uuid id PK
        string part "VIII|IX|X"
        string line "such as 2 or 11g; unique with its part"
        string name "the IRS's name for it"
        uuid parent_id FK "the line it's part of, such as 11 for 11g"
    }
    qualifications {
        uuid id PK
        string name
    }
    programs {
        uuid id PK
        uuid product_id FK "unique, required, kind program"
        uuid program_group_id FK "optional"
        int sort "optional, its place in lists; none come after, by name"
        timestamp archived_at
    }
    program_groups {
        uuid id PK
        string name
        string kind "group|race_team"
        uuid parent_id FK "optional, the group it's in"
        int sort
        timestamp archived_at
    }
    race_teams {
        uuid id PK
        uuid program_group_id FK "unique, required, kind race_team"
    }
    program_boat_classes {
        uuid id PK
        uuid program_id FK
        uuid boat_class_id FK "a class its sailors can sail"
    }
    offerings {
        uuid id PK
        uuid product_id FK "required"
        uuid session_id FK "required: its name, dates and camp"
        uuid term_id FK "required: its term"
        int price_cents
        int capacity
        timestamp archived_at
    }
    sessions {
        uuid id PK
        string name "such as Week 8 or Weekends only"
        date starts_on
        date ends_on
        string clubspot_camp_id FK "its Clubspot session's camp"
        string clubspot_session_id FK "unique"
        timestamp archived_at
    }
    terms {
        uuid id PK
        int year "such as 2026"
        string name "such as Spring; empty for the year term"
        date starts_on
        date ends_on
        timestamp archived_at
    }
    offering_schedule {
        uuid id PK
        uuid offering_id FK "required"
        int weekday "1-7, Monday to Sunday"
        time start_time
        time end_time
    }
    activities {
        uuid id PK
        uuid offering_id FK "required"
        date date
        time start_time
        time end_time
        uuid block_id FK
        timestamp archived_at
    }
    activity_blocks {
        uuid id PK
        date date
        string name
        timestamp archived_at
    }
    clubspot_camps {
        string id PK
        string name "such as 2027 Summer Sailing Camps"
        bool archived
        bool registration_closed
    }
    organizations {
        uuid id PK
        string name
        string kind "own|yacht_club|class_association|regional_organizer|governing_body|sailing_center"
        int fiscal_year_start_month "1-12, for kind own"
    }
    qualification_covers {
        uuid id PK
        uuid qualification_id FK
        uuid covers_id FK
    }
    boat_classes {
        uuid id PK
        string name
        int max_capacity "most sailors one boat safely takes; 0 for a powerboat"
        decimal footprint_sq_ft
        uuid account_id FK "where its upkeep is booked; empty for boat maintenance"
    }
    assets {
        uuid id PK
        string kind "sailboat|powerboat|motor|other"
        string name
        string make
        string model "hidden for a boat: its boat class"
        string identifier "HIN, VIN, or serial number"
        string registration_number
        int value_cents "book value, QuickBooks 1500"
        date acquired_on "empty counts from the start"
        date disposed_on "empty while CSC has it"
        string note "at most 280 characters"
        uuid location_id FK "the storage area it's kept in"
    }
    storage_areas {
        uuid id PK
        string name "unique, such as Docks"
        decimal area_sq_ft "usable area"
        string note "at most 280 characters"
    }
    boats {
        uuid id PK
        uuid asset_id FK "unique; a sailboat or powerboat"
        uuid boat_class_id FK
        string sail_number
    }
    organization_cost_accounts {
        uuid id PK
        uuid organization_id FK
        string cost_type "coach_wages|salaries|payroll_tax|powerboats|boat_maintenance|resources|cogs"
        uuid account_id FK
    }
```

`programs` is the subtype of a product of kind `program`, per `AGENTS.md`'s subtype pattern. A product with a program can't be deleted. A program that stops running is archived, not deleted, so its offerings and their registrations keep it (cyc-seattle/platform#413). The pickers of programs, of products, and of a plan's offerings leave out an archived program, its product and its offerings, and so does the website. The Data Studio's list of programs hides archived ones until someone clears its filter.

Each account links to the Form 990 line it's reported on, in `form_990_lines`: the lines of Parts VIII (revenue), IX (functional expenses) and X (balance sheet), with the IRS's names, such as IX 2, grants and other assistance to domestic individuals. The catalog-rules hook adds them, and only an admin changes them. The frozen-plans hook then links each account to the line its old part and line named, and works out every draft again. It keeps any account it can't link listed, and logs a warning for it at each start, until its line is there. A part and line are unique. A lettered line, such as 1e, links to the line it's part of, such as 1, through `parent_id`, as on the form. Reports group revenue by source by that top line, compared exactly, never by reading a line number: Part VIII line 1 is contributions and grants, line 2 program service revenue, and every other Part VIII line other revenue, and the engine warns about a revenue or expense account a line is booked to with no Form 990 line (cyc-seattle/platform#478).

A program area has one revenue account, and a product in an area books its sales there. A product's own `revenue_account_id` is for products in no area, and the Data Studio hides it once an area is set. The Data Studio asks for an area on a program and hides it on other kinds, but the database doesn't require one, since prod's programs had none when areas arrived. The engine warns about a program with no area, and the Google sync's audit about a product whose own account differs from its area's. A program area with products can't be deleted. Who holds a job in an area, such as Director, is a Crew term for the area ([crew-schema.md](crew-schema.md)), which the CRM policies can see. Anyone who signs in can see each area's name. `organizations` is in the [directory](#directory); our own, of kind `own`, hold their fiscal year, and only they can have a plan or a Financial Plan. `organization_cost_accounts` lists which account each calculated cost (coach wages, payroll tax, and so on) is recorded in, one row per cost type. Directus can't make a pair of columns unique, so nothing stops a second row for a cost type, and the engine then uses whichever it reads last. Staff levels and boat rates name no account; a boat class can name the account its upkeep goes to. QuickBooks Classes split those accounts by program, which the engine's per-product P&L shows. `assets` is the asset list: each boat and piece of equipment CSC owns, by `kind`: a sailboat, a powerboat such as a RIB, a motor, or other, such as a trailer or the van. `value_cents` is its book value, as in QuickBooks account 1500. A sailboat or powerboat also has a `boats` row, with its class, such as Opti or RIB, per `AGENTS.md`'s subtype pattern; its class is its model, so the Data Studio hides `model` for one. The engine counts the boats of each class that CSC has on each day: from `acquired_on`, or from the start when it's empty, until `disposed_on`. A boat CSC plans to buy is a row with the date it's expected. Motors and other assets are listed, not counted. A boat class with boats can't be deleted. Each asset's `location_id` names the storage area it's kept in, such as Docks, Dry Storage or Yard Arm, which has its usable `area_sq_ft`; Sail Team's Inventory compares what each area holds with it. A storage area with assets can't be deleted. The powerboat classes, RIB and Support, take 0 sailors, and their `account_id` books their upkeep to Powerboats; a class with none books it to boat maintenance. Catalog Writers change the list, and Catalog Readers and planners see it.

### Directory

```mermaid
erDiagram
    organizations ||--o{ venues : runs

    organizations {
        uuid id PK
        string name
        string short_name
        string kind "own|yacht_club|class_association|regional_organizer|governing_body|sailing_center"
        string website
        uuid logo FK "a file"
        int fiscal_year_start_month "1-12, for kind own"
    }
    venues {
        uuid id PK
        string name
        uuid organization_id FK "optional"
        text address
        json aliases "other names it goes by"
    }
```

The directory is who runs an event and where: the clubs and organizers we sail with, our own organizations among them, and their venues. Only an admin changes it; the catalog and plan policies read it. A venue's organization is optional, since we don't track who runs a public marina. Every foreign key to it restricts delete, so an organization or venue still in use can't be deleted. A venue's location and time zone come with the dusk rule.

### Financial Plans

```mermaid
erDiagram
    organizations ||--o{ financial_plans : "plans for"
    financial_plans |o--o{ financial_plans : "started from"
    financial_plans ||--o{ plans : holds
    program_areas |o--o{ plans : "has plan"

    financial_plans {
        uuid id PK
        uuid organization_id FK
        int fiscal_year "the plan year"
        string name
        string note "at most 280 characters, can change after it's frozen"
        string status "draft|frozen|checkpoint"
        date effective_from "active from, one per organization, year, and date"
        uuid parent_id FK "the Financial Plan it started from, or a checkpoint's draft"
        uuid frozen_by
        timestamp frozen_at
        uuid user_created "who added it, or saved the checkpoint"
        timestamp date_created "when"
        timestamp archived_at "hides it from Planning's list"
    }
    plans {
        uuid id PK
        uuid financial_plan_id FK
        string kind "program_area|operations"
        uuid program_area_id FK "null for the Operations Plan"
        json notes "the planner's short notes, for their AI"
    }
```

A Financial Plan is for one organization and one plan year (`fiscal_year`), and holds one Operations Plan and at most one Program Plan for each program area. A Program Plan names its program area, and an Operations Plan names none. A plan is in one Financial Plan, and never moves to another. A year can have several drafts at once, to weigh options.

A plan's `notes` hold what the planner wants that the plan's numbers don't capture, in their own words, such as "every Monday, Wednesday and Friday, except on school holidays, from 4pm until dusk". It's a list of short notes, each one line of at most 280 characters, with inline markdown. Their AI reads them when it fills in the plan. The engine never does. Like every input, they're frozen with the Financial Plan.

Every `note` a person writes, on a Financial Plan, an offering, a line, a charge, a capital item or an asset, holds at most 280 characters, with inline markdown only: bold, italic, code and links.

A planner starts a Financial Plan by adding a `financial_plans` row. Given a `parent_id`, a Financial Plan for the same organization, from any year, the `frozen-plans` hook copies the parent's plans into it a moment after: a draft copy of each, with every row, and each link pointing at the copy of the row it linked to, a cost center's included. A copy for the same year keeps the same actuals: each plan offering's `offering_id`, planned session's `session_id`, and term's `term_id`. Started from another year's, its dates move to its own year. A camp week, a planned session that starts on a Monday and ends that week, moves 52 weeks a year, so it keeps its weekday, and so do activities and blocks. Other planned sessions, terms and closed dates move by whole years, and a budget line's `fiscal_year` with them. It starts with no actuals, and its terms with no catalog terms: Sync from plan makes them once it's frozen, since 2028's Guppies week 3 isn't 2027's. A term keeps its name, so "2027 Spring" becomes "2028 Spring". A copy makes no catalog rows, so any Plan Admin starts one ([cyc-seattle/platform#430](https://github.com/cyc-seattle/platform/issues/430)). Each copied planned session and offering records the row it came from in `copied_from_id`. In a frozen Financial Plan, a Plan Admin can still change a plan offering's `offering_id`, a planned session's `session_id`, and a term's `term_id`, so Sync from plan can write back the actuals it makes. A Plan Admin who isn't a Plan Writer can change only those in a Program Plan. Either way, a plan offering links only to a catalog offering of its own program, a planned session only to a catalog session whose dates overlap its own, and a term only to the catalog term with its year and name. A Plan Admin can also add a plan to a draft, or delete one with its rows. Its organization, year, and parent never change. Deleting a draft Financial Plan deletes its plans, their rows and its results.

A Plan Admin freezes a Financial Plan by setting its `status` to `frozen`, and the database refuses it without an Operations Plan. Freezing is one way: a frozen Financial Plan never turns back into a draft ([cyc-seattle/platform#540](https://github.com/cyc-seattle/platform/issues/540)). When it's frozen, the hook works out its results once ([A Financial Plan's results](#a-financial-plans-results)), and they record the engine that did. A frozen Financial Plan never changes, apart from its `name`, its `note`, such as "Reviewed with the board", the date it's active from, and whether it's archived.

Once, at the maintainer's request, a migration (`cyc0022`) broke both rules for prod's 2026 Financial Plans: it set which plan each started from, and made "2026 with conflicts resolved" a draft again, clearing its freeze stamps and its results for the hook to work out again. It was a one-off, not a feature: the rules stand, and another such fix needs a reviewed migration of its own.

A frozen Financial Plan doesn't copy the catalog. Its results are the record, so nothing reads the catalog for them again. A new version started from it uses the catalog as it is today: today's products, accounts, boat classes, and the organization's fiscal year.

#### How a frozen Financial Plan is kept

A frozen Financial Plan is the record of what was decided, such as the P&L the board reviewed, so it's kept through engine and schema changes ([cyc-seattle/platform#540](https://github.com/cyc-seattle/platform/issues/540)):

- **Its results are never worked out again.** They're the record, and they keep the engine that froze them. A later engine would move its figures, by tens of thousands of dollars an area in [cyc-seattle/platform#538](https://github.com/cyc-seattle/platform/issues/538).
- **Its inputs follow a schema change that keeps their meaning.** A migration may rewrite its rows when the fact stays the same in a new shape, such as minutes on the water becoming on and off times. It never changes a stored figure, but may fill one in that the results were frozen without, worked out as the engine works it out, such as `activity_hours`. When a change can't keep the meaning, its rows stay as they were, and it still reads from its stored results. Each migration that breaks a planning field says which it does for frozen plans ([Migrations](backend.md#migrations)).
- **Updating it means planning it again as a new version.** A planner starts a draft from it, its parent, from any year ([cyc-seattle/platform#369](https://github.com/cyc-seattle/platform/issues/369)). The draft gets today's model and engine. They compare the two, and a Plan Admin freezes the draft as the new version if it's wanted, and gives it the date it's active from. The original stays as it was.

`cyc0063` gave the 2026 frozen plans' activities on-water times from their `on_water_minutes`, their time off split evenly, and their results `activity_hours`. A program area's or term's row whose offerings no longer add up to its stored counts, because a product moved area since, kept it empty.

#### A checkpoint of a draft

Anyone who may edit a draft can save a checkpoint of it, with a note such as "Before Summer staffing changes", so a draft that a bad edit breaks can be started again ([cyc-seattle/platform#547](https://github.com/cyc-seattle/platform/issues/547)). `POST /frozen-plans/drafts/<Financial Plan id>/checkpoints`, with `{ "note": "..." }`, answers with the checkpoint's `id`. The note is one line of up to 280 characters. The hook saves it in one transaction, which holds the draft's row, so no write to the draft lands in the middle:

- It adds a Financial Plan with the draft's organization, year and name, the note, `status` `checkpoint`, `parent_id` the draft, and `user_created` and `date_created` for who saved it and when.
- It copies the draft's plans and rows into it, as a copy from a parent does, actuals included, since the year is the same.
- It works out the checkpoint's results, and records the engine that did, as a freeze does.

A checkpoint is kept like a frozen Financial Plan: its plans, their rows, and its results never change, and it's never worked out again. Only its name, its note, and whether it's archived change. It's never active, never frozen, never a draft again, and never deleted, and Sync from plan never reads it. Only the hook makes one: the triggers refuse a draft becoming a checkpoint unless the hook's transaction set `cyc.saving_checkpoint`. A draft with checkpoints can't be deleted, so archive it instead. Sail Team lists a draft's checkpoints on the draft, not in the list of Financial Plans.

To recover a draft, a planner starts a new draft from one of its checkpoints, as from any parent. The broken draft stays, for them to archive. If it's in force, a Plan Admin moves its date to the new draft.

Every Financial Plan records `user_created` and `date_created`, which Directus fills in. A migration filled them in for those added before, from Directus's record of each one's create, and left them empty where there was none.

A Plan Admin makes a Financial Plan active by giving it an `effective_from` date (cyc-seattle/platform#251). The plan in force on a day is the one for its organization and year with the latest date on or before it, until the next one's date, and `planInForce` in `@cyc-seattle/platform/planning` finds it. A draft can be active: directors keep changing it while it's in force, and its results keep up. Freezing it stops it changing, and it stays in force. A Plan Admin can change or clear any Financial Plan's date, a frozen one's included. No two for an organization's year share a date, which the trigger checks and a partial unique index on `financial_plans` backs. An active Financial Plan can't be deleted until its date is cleared. Directus's revisions record who changed a date, and when. Today is the database's date, in UTC.

A Plan Admin archives a Financial Plan, a draft or a frozen one, by setting `archived_at`, which hides it from Planning's list, and clears it to bring the plan back. Archiving changes nothing else, so a frozen one can be archived too. The plan in force can't be archived, nor can one active from a later date, and an archived one can't be given a date (cyc-seattle/sail-team#82).

#### A frozen Financial Plan never changes

A frozen Financial Plan, every plan in it, and every row in those, never change, even for an admin. Directus skips permissions for an admin, so two things enforce it:

- The `frozen-plans` hook (`stacks/backend/frozen-plans.cjs`) refuses such a request with a 403 and a clear reason. Directus runs its filters for every user. The hook also stamps who froze a Financial Plan. A write that skips the hook, such as a flow's data step, leaves `frozen_by` empty.
- Database triggers refuse the same writes on every path, including the ones that skip Directus's filters, such as a flow's data steps. The hook installs them when Directus starts, and again after each schema change if they've changed or a table lost its trigger. An install gives up after 5 seconds waiting for a lock, and logs the failure. The `frozen-plans-check` step of the `backend` deploy, which runs whenever the schema or the triggers change, fails the deploy if a planning table lacks its trigger. Each one locks the Financial Plan it checks until the write commits, so a Financial Plan can't be frozen while a write to one of its rows is still open. Directus shows a trigger's refusal with its reason when it creates or updates a row. When it deletes one, it answers with a 500, which shows the reason only to an admin.

Together they refuse:

- changing a frozen Financial Plan, apart from its name, its note, its date, and whether it's archived, or deleting it, or turning it back into a draft
- changing a checkpoint, apart from its name, its note, and whether it's archived, deleting it, or changing its plans or a row in one of them
- a draft becoming a checkpoint, other than in the hook's save, and deleting a draft with checkpoints
- freezing a Financial Plan without an Operations Plan
- a new Financial Plan that isn't a draft, or one that starts from another organization's or year's
- changing a Financial Plan's organization, year, or parent
- adding, changing, or deleting a frozen Financial Plan's plans, or a row in one of them
- a second Operations Plan, or a second Program Plan for an area, in one Financial Plan
- moving a plan to another Financial Plan, or a row to another plan
- a row that links to a row in another Financial Plan, such as an offering whose `term_id` is another Financial Plan's term
- a Program Plan without its program area, or an Operations Plan with one
- a note in a plan's `notes` that isn't one line of at most 280 characters
- writing a Financial Plan's results, except by the hook, a whole set at a time into one with none, or changing or deleting a frozen one's
- two Financial Plans for an organization's year active from the same date, deleting an active one, archiving the plan in force or one active from a later date, or giving an archived one a date
- a bonus, or a bonus's product, in a Program Plan

A row's link to a catalog row restricts delete, so deleting a catalog row a plan uses fails instead of reaching into a frozen plan. A row's link to its plan, and a plan's to its Financial Plan, cascade, so deleting a draft takes everything in it. Links between rows of one Financial Plan, such as an activity's block or an offering's term, are checked at the end of the statement, so a cascade can delete both. A link from a Program Plan to its Operations Plan's term or salaried position restricts delete, so an Operations Plan whose terms or positions a Program Plan uses can't be deleted on its own; Directus answers with a 500. Deleting the draft Financial Plan deletes both.

An admin can still get past this in two ways, as a last resort: by changing a planning collection's fields or relations in the Data Studio, which changes the table itself, or by running SQL as the database's owner, which can turn the triggers off. On the CI stack, `backend:frozenPlansDeletable` lets the integration tests delete a frozen Financial Plan, with its plans, their rows, and its results, so they can clean up. Through the API, only the first admin account can. The triggers can't tell which Directus user is writing, so in the CI stack's database they allow those deletes on every path. The prod stack refuses that flag.

### Program Plan

```mermaid
erDiagram
    plans ||--o{ plan_programs : contains
    products ||--o{ plan_programs : "settings of"
    plans ||--o{ plan_offerings : contains
    plans ||--o{ plan_sessions : contains
    plan_sessions |o--o{ plan_offerings : "runs in"
    products |o--o{ plan_offerings : "offering of"
    sessions |o--o{ plan_sessions : "became"
    offerings |o--o{ plan_offerings : "became"
    plan_terms |o--o{ plan_offerings : "term of, in the Operations Plan"
    plan_offerings |o--o{ plan_activities : runs
    plans ||--o{ plan_activity_blocks : contains
    plan_activity_blocks |o--o{ plan_activities : "shares the costs of"
    program_areas |o--o{ plan_activity_blocks : "pays for, with no offerings"
    plan_activities ||--o{ plan_activity_staff : "staffed by"
    plan_activities ||--o{ plan_activity_boats : uses
    plan_activities ||--o{ plan_activity_costs : costs
    accounts |o--o{ plan_activity_costs : "booked to, with no rate"
    plan_rates |o--o{ plan_activity_costs : "priced at, in the Operations Plan"
    boat_classes ||--o{ plan_activity_boats : "boat class"
    plan_boat_providers ||--o{ plan_activity_boats : "provides, in the Operations Plan"
    staff_levels |o--o{ plan_programs : coaches
    staff_levels |o--o{ plan_activity_staff : "staff at"
    plan_salaried_positions |o--o{ plan_activity_staff : "position at, in the Operations Plan"
    staff_levels |o--o{ plan_labor_lines : "does the work"
    plan_offerings ||--o{ plan_budget_lines : "direct lines"
    plan_offerings ||--o{ plan_labor_lines : "direct labor"
    accounts ||--o{ plan_budget_lines : "booked to"
    accounts ||--o{ plan_labor_lines : "booked to"

    plan_programs {
        uuid product_id FK "the program"
        uuid staff_level_id FK
        decimal sailors_per_coach
        decimal sailboats_per_powerboat
        string note "the program's rules and intent"
    }
    plan_sessions {
        string name "such as Week 8"
        date starts_on
        date ends_on
        int sort
        uuid session_id FK "the catalog session it became, or none"
        uuid copied_from_id "no FK: a row in another Financial Plan"
    }
    plan_offerings {
        uuid product_id FK
        uuid plan_session_id FK "its name and dates"
        uuid offering_id FK "the catalog offering it became, or none"
        uuid copied_from_id "no FK: a row in another Financial Plan"
        uuid term_id FK "in the Operations Plan, or none"
        int capacity
        int target_enrollment
        int price_cents "per kid"
        decimal cogs_rate
        string note "at most 280 characters"
    }
    plan_activities {
        uuid offering_id FK "none: its block's offerings share it"
        date date
        time start_time
        time end_time
        time on_water_start_time "none: not on the water"
        time on_water_end_time "none: not on the water"
        string kind "practice|regatta|clinic|travel|setup|clean_up"
        boolean uses_boats
        uuid block_id FK
    }
    plan_activity_blocks {
        date date
        string name
        int on_water_cap
        decimal on_water_share
        uuid program_area_id FK "pays when it has no offerings"
    }
    plan_activity_staff {
        uuid activity_id FK
        uuid staff_level_id FK "or"
        uuid position_id FK "in the Operations Plan"
        int count
        string pay "salary|hourly, for a position"
    }
    plan_activity_boats {
        uuid activity_id FK
        uuid boat_class_id FK
        uuid provider_id FK "in the Operations Plan"
        int count
    }
    plan_activity_costs {
        uuid activity_id FK
        string name "such as Food"
        uuid rate_id FK "in the Operations Plan, or"
        decimal quantity "at the rate"
        uuid account_id FK "with no rate"
        int amount_cents "the whole cost, with no rate"
    }
    plan_labor_lines {
        string name
        string cost_center_type "offering|product|program_area|pool|fundraising|org"
        uuid cost_center_id
        uuid staff_level_id FK
        decimal hours
        uuid account_id FK
        string function
        string note "at most 280 characters"
    }
    plan_budget_lines {
        string name
        uuid account_id FK "not an asset account"
        string function
        string cost_center_type "offering|product|program_area|pool|fundraising|org"
        uuid cost_center_id
        int amount_cents
        int fiscal_year
        string note "at most 280 characters"
    }
```

All of an offering's revenue and costs go in its plan's year, and its dates may run past either end of that year, as a winter program's do ([cyc-seattle/platform#252](https://github.com/cyc-seattle/platform/issues/252)). Its enrollment is a whole number of kids, and its revenue is `price_cents` × enrollment.

The plan holds its own sessions and offerings, and the catalog holds actuals: what was really sold or run ([cyc-seattle/platform#430](https://github.com/cyc-seattle/platform/issues/430)). A planned session, in `plan_sessions`, is what families pick, such as Week 8 or Tuesdays & Thursdays, with its dates. A plan offering is a product, usually a program, in a planned session, through `product_id` and `plan_session_id`. Its `offering_id` is the catalog offering it became, an actual, and a planned session's `session_id` the catalog session; each is empty until the plan's offering is in the catalog. Deleting a catalog offering or session a plan names is refused. A copy of a planned session or offering records the row it was copied from in `copied_from_id`, a plain id with no foreign key, since that row is in another Financial Plan and may be deleted.

The engine and a Financial Plan's results name a plan offering by its planned session, after its product, and fall back to its catalog offering. Its dates are its planned session's: it has none of its own. A plan offering written with only its `offering_id` takes its catalog offering's product, and the plan's planned session with the name and dates of the catalog offering's session, made if there's none, or else named by the catalog offering without its program's name. One written with neither a product nor a catalog offering is refused. Planned once in a Financial Plan, a catalog offering has its plan's numbers there, and the engine warns about one planned twice, since Directus can't make the pair unique.

An offering can be in one of its Financial Plan's terms, by `term_id`, or in none, such as Adult Learn to Sail (cyc-seattle/platform#251).

Each activity is a dated row. The planner enters them, or a tool such as a scheduler or an agent writes them; nothing creates them automatically. Setup, clean up and travel are activities of their own, of kinds `setup`, `clean_up` and `travel`, so they show on the calendar and their staff are paid for them ([cyc-seattle/platform#471](https://github.com/cyc-seattle/platform/issues/471)). A travel day is linked to its trip.

Each program has one `plan_programs` row in its area's Program Plan: the staff level that coaches it, how many sailors one coach at that level can take, how many of its sailboats one powerboat can watch (US Sailing's number differs by the sailors' experience), and its `note`. A program's `note` is its rules and intent, in the planner's words, for whoever plans it, and the engine never reads it ([cyc-seattle/platform#149](https://github.com/cyc-seattle/platform/issues/149)). It's one note of at most 280 characters, where a plan's own `notes` are a list ([cyc-seattle/platform#549](https://github.com/cyc-seattle/platform/issues/549)). `cyc0066` joined each program's list of notes with "; ", frozen plans' included. Being in a plan, it's copied with it, so two drafts can try different settings. Directus can't make a pair of columns unique, so nothing stops a second row for a program, and the engine then uses whichever it reads last.

Each activity's rows say what it's given: `plan_activity_staff`, a number at a staff level or one salaried position, paid out of the salary or by the hour; `plan_activity_boats`, its boats of a class, sailboats or powerboats such as RIBs, and the provider that supplies them; and `plan_activity_costs`, its other costs, such as airfare, lodging, miles, an entry fee or food: a quantity at one of the year's rates, or else the whole amount on one account, which the planner works out. Trips are gone ([cyc-seattle/platform#477](https://github.com/cyc-seattle/platform/issues/477)). An activity's `on_water_start_time` and `on_water_end_time` say when, within its times, its boats are on the water, such as the middle two hours of a practice ([cyc-seattle/platform#538](https://github.com/cyc-seattle/platform/issues/538)). Its boats are out for its whole time, and with neither time they aren't on the water, such as an overnight's boats at anchor ([cyc-seattle/platform#544](https://github.com/cyc-seattle/platform/issues/544)). The catalog-rules hook refuses only one of them. Its staff are on for its whole time. Directus can't compare them with the activity's times, so the [engine](planning-engine.md) warns about times outside them, and counts only the part within. They replace the activity's `on_water_minutes`, which `cyc0063` turned into times in the frozen plans ([cyc-seattle/platform#540](https://github.com/cyc-seattle/platform/issues/540)). The planner, or their AI, writes them. Nothing derives them.

A block, in `plan_activity_blocks`, is the activities on one date whose offerings share the costs of the ones with no offering, such as Summer Camp on July 13: its setup, its clean up, and a shared activity holding the powerboats every camp uses, beside each camp's own activity with its own staff and sailboats. Each activity is in at most one block, through `block_id`. An activity with no offering belongs to its block. Every foreign key restricts delete, so an activity's rows go before the activity, and its `block_id` before the block. A block's `on_water_cap` and `on_water_share` say how many of its sailors are on the water at once, such as at most 6 of a team at a regatta, or 60% of them. The [engine](planning-engine.md) sizes the block's coaches and boats for them, and leaves enrollment and fees alone. A block with no offerings, such as camp setup the week before Summer camps start, names the program area that pays for it in `program_area_id`, and the area's offerings share its costs ([cyc-seattle/platform#542](https://github.com/cyc-seattle/platform/issues/542)).

A program area's plan holds only offerings of that area's programs, and the engine warns about any other.

A budget line counts in its `fiscal_year`. Capital goes in the Operations Plan's ranked `plan_capital_items`, and the database refuses a budget line on an asset account, or making an account with budget lines an asset. A cost on a product or a program area is divided among its offerings by MTDC (modified total direct costs: an offering's direct costs, less those on accounts excluded from MTDC). Whether a cost counts is set on its account: clearing an account's `included_in_mtdc` leaves every cost on it out, as [2 CFR 200.1](https://www.ecfr.gov/current/title-2/section-200.1) does for equipment, rent, participant support and the rest.

`plan_labor_lines` hold labor not tied to an activity, such as head-instructor weeks, training and boat-maintenance labor, priced at a staff level.

### Operations Plan

```mermaid
erDiagram
    plans ||--o{ plan_rates : contains
    accounts ||--o{ plan_rates : "booked to"
    plans ||--o{ plan_payroll_taxes : contains
    plans ||--o{ plan_staff_levels : contains
    staff_levels ||--o{ plan_staff_levels : "rate for"
    plans ||--o{ plan_salaried_positions : contains
    plans ||--o{ plan_pools : contains
    plans ||--o{ plan_bonus_owners : contains
    plans ||--o{ plan_closed_dates : contains
    plans ||--o{ plan_terms : contains
    terms |o--o{ plan_terms : "became"
    plans ||--o{ plan_capital_items : contains
    accounts ||--o{ plan_capital_items : "booked to"
    boat_classes ||--o{ plan_boat_rates : "rate for"
    plans ||--o{ plan_boat_providers : contains
    plan_boat_providers ||--o{ plan_boat_provider_rates : charges
    boat_classes ||--o{ plan_boat_provider_rates : "rate for"
    plan_salaried_positions ||--o{ plan_salaried_bookings : "hours"
    products |o--o{ plan_salaried_bookings : "booked to"
    program_areas |o--o{ plan_salaried_bookings : "booked to"
    plan_pools |o--o{ plan_salaried_bookings : "booked to"
    plans ||--o{ plan_revenue_charges : contains
    accounts ||--o{ plan_revenue_charges : "booked to"
    people |o--o{ plan_salaried_positions : "in the position"
    plan_bonus_owners ||--o{ plan_bonus_owner_products : owns
    plan_salaried_positions |o--o{ plan_bonus_owners : "paid by"
    plan_terms |o--o{ plan_bonus_owners : "paid in"
    products ||--o{ plan_bonus_owner_products : "owned by"

    plan_rates {
        string name "such as Lodging, a night"
        int amount_cents "for one"
        string unit "as it reads after a number, such as nights"
        uuid account_id FK
    }
    plan_payroll_taxes {
        string name
        decimal wage_share "share of wages, or"
        decimal hourly_cents "per paid hour"
    }
    plan_staff_levels {
        uuid staff_level_id FK
        int hourly_rate_cents "0 for a volunteer"
    }
    plan_salaried_positions {
        string name
        int annual_salary_cents
        int hourly_coaching_rate_cents "its own rate, when paid by the hour"
        uuid person_id FK "the person in it"
    }
    plan_salaried_bookings {
        uuid position_id FK
        uuid product_id FK "or the area or the pool"
        uuid program_area_id FK "or the product or the pool"
        uuid pool_id FK "or the product or the area"
        decimal hours
    }
    plan_boat_rates {
        uuid boat_class_id FK
        int fuel_per_hour_cents "each hour one of its boats is on the water"
        int maintenance_per_boat_hour_cents "upkeep, each hour on the water"
    }
    plan_boat_providers {
        string name "such as CSC, Participants or Regatta host"
        boolean owned_by_organization "its boats are the organization's"
    }
    plan_boat_provider_rates {
        uuid provider_id FK
        uuid boat_class_id FK
        int per_day_cents "each day one of its boats is out"
    }
    plan_pools {
        string name
        string function "program|management|fundraising; every line in it takes it"
    }
    plan_revenue_charges {
        string name
        decimal rate "share of each offering's revenue"
        json product_kinds
        uuid account_id FK "revenue adds revenue, expense a cost"
        string note "at most 280 characters"
    }
    plan_bonus_owners {
        string role_name
        uuid account_id FK
        uuid position_id FK "the position it pays"
        uuid term_id FK "the one term it's paid in, or every term"
    }
    plan_closed_dates {
        date date
        string name
    }
    plan_terms {
        string name "such as Spring; empty for the year term"
        date starts_on
        date ends_on
        uuid term_id FK "the catalog term it became"
    }
    plan_capital_items {
        string name
        int amount_cents
        uuid account_id FK "an asset account"
        int sort "required, rank: 1 is the most needed; left empty, it goes last"
        string note "at most 280 characters"
        string link "a quote or listing"
    }
    plan_bonus_owner_products {
        uuid bonus_owner_id FK
        uuid product_id FK
        decimal bonus_rate "share of the program's bonus base"
        decimal shared_cost_rate "set charge on its MTDC, in its bonus base; may be 0"
    }
```

`plan_rates` lists the year's standard prices, such as lodging a night or mileage a mile, each with its unit as it reads after a number, such as nights, and booked to an account; an activity's cost can be a quantity at one. `plan_payroll_taxes` lists each payroll tax, its own line on the P&L: a share of wages, such as Social Security, or an amount for each paid hour, such as L&I. A row sets one of the two. Plan Admins edit them in the Data Studio. Each staff level, salaried position and boat class also has one rate for the year, so each has a single row. The staff levels themselves are in the [catalog](hr-schema.md): a `plan_staff_levels` row is one level's hourly rate, $0 for a volunteer, and a Program Plan's program, activity staff, or labor line picks its level from the catalog. The engine prices it at the rate in the same Financial Plan's Operations Plan, and warns when there's none. A boat class's rates are its fuel and upkeep for each hour one of the organization's boats is on the water.

`plan_boat_providers` lists who supplies an activity's boats, such as CSC, a charter company, participants or a regatta host (cyc-seattle/platform#532). A provider whose boats are `owned_by_organization` is the organization itself: its boats count against the asset list and cost upkeep. Each of `plan_boat_provider_rates` is what one of a provider's boats of a class costs a day; a class it has no rate for is free. An activity's boat row names its provider, in the same Financial Plan's Operations Plan. Directus can't make a pair of columns unique, so nothing stops two rates for one provider and class, and the engine uses whichever it reads last.

The plans don't say how many boats the organization has: the [asset list](#core-catalog) does, the same for every plan. The engine warns when the activities give out more of the organization's boats of a class at once than it has that day; other providers' boats don't count.

`plan_revenue_charges` lists the charges set as a share of revenue, such as scholarships, the program buffer, B&O tax, and card fees. Each applies to every offering of the product kinds it names, at its rate × the offering's revenue. A charge on a revenue account adds revenue, such as the card fees families pay; on an expense account, it adds a cost. Its account says whether it counts in MTDC: scholarships, the program buffer and B&O tax are on accounts excluded from it.

The Operations Plan also holds the offerings of products in no area: merchandise, storage and charters. It also holds each program area's storage rent, such as the dinghy float, as a line charged to the area and booked to the Storage account under 7350 Occupancy/Rent, which sail-team's Storage tab reads (cyc-seattle/platform#251).

A salaried booking names a product, or a program area whose offerings share it by MTDC.

A salaried position can name the person in it. The engine doesn't read it. Plans budget hourly staff
by staff level and name no one; who holds a job, and what they're paid, is a Crew term
([crew-schema.md](crew-schema.md)). A person merge stops on a duplicate named in a position, since a
frozen Financial Plan never changes.

An indirect cost pool, in `plan_pools`, is a group of indirect costs, such as Management and general or program admin. Its `function` is every line's in it, whatever the line's account says, so program admin is program services though its salary is on accounts management salary uses too ([Function](planning-engine.md#function)). A frozen Financial Plan's results keep the functions they were calculated with. It holds the lines put in it, and the part of a salaried person's pay that isn't charged to a program. The pools are allocated to the program offerings by their share of MTDC, and a product that isn't a program takes none ([Indirect costs](planning-engine.md#indirect-costs)).

A bonus owner's programs, in `plan_bonus_owner_products`, each set its `bonus_rate` and `shared_cost_rate`. In each term, its bonus is the sum over its programs of `bonus_rate * (revenue - direct_costs - shared_cost_rate * mtdc_before_bonus)`, if that's above zero. The shared cost rate stands in for the program's indirect costs, so another program's year never changes the bonus. Scholarships never lower it ([Bonuses](planning-engine.md#bonuses)). Every bonus is in the Operations Plan, which the database enforces. `position_id` names the salaried position the bonus pays, so the engine can add up that person's pay. `term_id` limits it to one term, such as Winter; empty pays it in every term.

`plan_capital_items` is the ranked list of what the organization means to buy, such as a powerboat, with the most needed first. Planners drag the rows into order in the Data Studio. Every item has a rank: one added without one goes last in its plan. Each is capital on the organization, and the engine says how far down the list the year's money goes.

`plan_terms` lists the year's terms, such as Spring, each with its first and last day. A term's name never holds the year, which is its Financial Plan's, and the year term, which covers the whole year, has none. An Operations Plan has each name once, and one term with no name, which the database enforces. A plan offering names its term by `term_id`, which it must have. Terms are in the Operations Plan, so every Program Plan shares them. A term's dates don't limit its offerings' dates, but the engine warns about a planned session that starts outside its offering's term, unless it's the year term ([Terms](planning-engine.md#terms)). `term_id` on a plan term is the catalog term it became, which Sync from plan writes back. A plan frozen before terms (cyc-seattle/platform#251) has none.

`terms` is the catalog's: a year, a name, empty for the year term, and a first and last day. A catalog rule refuses a second term with the same year and name, archived ones included, since Directus can't make two fields unique together. Each catalog offering is in one by `term_id`, which it must have, and a term with offerings can't be deleted. The website doesn't read terms ([cyc-seattle/platform#457](https://github.com/cyc-seattle/platform/issues/457)). Crew's `crew_terms`, who holds a position and when, is unrelated.

`plan_closed_dates` lists the days the organization is closed, such as Labor Day. Agents read them when they write activities, and the engine warns about an activity on one.

The Operations Plan also holds `plan_budget_lines` and `plan_labor_lines` for pool and org lines (insurance, the clubhouse fee, fundraising, equipment). They have the same shape as an area plan's lines.

### A Financial Plan's results

```mermaid
erDiagram
    financial_plans |o--o| plan_results : "organization's totals"
    financial_plans |o--o{ plan_result_lines : lines
    financial_plans |o--o{ plan_result_pnl : "P&L"
    financial_plans |o--o{ plan_result_positions : pay
    financial_plans |o--o{ plan_result_bonuses : "bonuses, by term"
    plan_result_bonuses ||--o{ plan_result_bonus_programs : "programs' parts"
    plan_result_bonuses ||--o{ plan_result_bonus_lines : "what its base counts"
    plan_result_lines ||--o{ plan_result_bonus_lines : "counted in"
    financial_plans |o--o{ plan_result_shared_costs : "costs split into shares"
    plan_result_shared_costs |o--o{ plan_result_lines : "shares"
    plan_result_shared_costs |o--o{ plan_result_shared_costs : "shares"
    plan_result_shared_costs |o--o{ plan_result_bonus_lines : "shares"
    plan_result_positions |o--o{ plan_result_lines : "salary shares"
    plan_result_positions |o--o{ plan_result_shared_costs : "salary shares"
    plan_result_bonus_programs |o--o{ plan_result_lines : "bonus shares"
    plan_result_bonus_programs |o--o{ plan_result_shared_costs : "shared cost shares"
    plan_result_bonus_programs |o--o{ plan_result_bonus_lines : "shared cost shares"
    financial_plans |o--o{ plan_result_capital : "capital, ranked"
    financial_plans |o--o{ plan_result_warnings : warnings
    plans |o--o{ plan_result_lines : "charged in"
    plans |o--o{ plan_result_pnl : "charged in"
    plans |o--o{ plan_result_bonuses : "paid in"
    plans |o--o{ plan_result_warnings : about
    accounts ||--o{ plan_result_lines : "booked to"

    plan_results {
        uuid financial_plan_id FK "unique"
        timestamp calculated_at
        string platform_version "the engine that worked them out, such as 3.0.0+engine.4bf7ee983f42"
        timestamp values_checked_at "when its rows' values were worked out, or a frozen one's checked"
        int revenue_cents "net of cost of goods sold"
        int expenses_cents
        int change_in_net_assets_cents
        int capital_purchases_cents
        int net_change_in_cash_cents
        int indirect_cents "every indirect cost pool"
        int program_mtdc_cents "every program offering's MTDC"
        decimal indirect_cost_rate "indirect_cents / program_mtdc_cents; null with none"
    }
    plan_result_lines {
        uuid financial_plan_id FK
        uuid plan_id FK "the plan it's charged in"
        string cost_center_type
        uuid cost_center_id
        string cost_center_name
        uuid account_id FK
        string function
        int amount_cents
        text line "the engine's name for it"
        text line_name "such as Payroll tax"
        text explanation
        uuid pool_id "for indirect costs, the pool"
        string line_kind "the same on every offering"
        string calculated_as "entered|quantity_at_rate|percent_of_amount|share"
        decimal quantity "added up over a blend's parts"
        string quantity_unit "such as hours"
        decimal unit_rate_cents "null for a blend of rates"
        decimal percent_rate
        int percent_of_cents
        string percent_of "such as wages"
        uuid shared_cost_id FK "a share's whole, when it's a shared cost"
        uuid position_result_id FK "a share's whole, when it's a salary"
        uuid bonus_program_id FK "a share's whole, when it's a program's part of a bonus"
        decimal share_percent
        decimal share_basis "such as 20 target enrollment"
        int rounding_cents
    }
    plan_result_shared_costs {
        uuid financial_plan_id FK
        uuid plan_id FK "the plan it's charged in"
        string name
        int amount_cents
        string split_by "target_enrollment|own_mtdc|mtdc|hours|revenue|boats|bonus_mtdc|indirect_costs|bonus_base|evenly"
        decimal split_total
        string calculated_as "entered|quantity_at_rate|percent_of_amount|share"
        decimal quantity "added up over a blend's parts"
        string quantity_unit "such as hours"
        decimal unit_rate_cents "null for a blend of rates"
        decimal percent_rate
        int percent_of_cents
        string percent_of "such as wages"
        uuid shared_cost_id FK "a share's whole, when it's a shared cost"
        uuid position_result_id FK "a share's whole, when it's a salary"
        uuid bonus_program_id FK "a bonus base's shared costs' program"
        decimal share_percent
        decimal share_basis "such as 20 target enrollment"
        int rounding_cents
    }
    plan_result_pnl {
        uuid financial_plan_id FK
        uuid plan_id FK
        string level "offering|product|program_area|program_area_term"
        uuid subject_id
        string name
        int revenue_cents
        int expense_cents
        int net_cents
        int mtdc_cents
        int enrollment
        int days
        int sailor_days
        decimal activity_hours "null where a frozen one's offerings no longer add up"
        int allocated_capacity
        int breakeven_enrollment
        text revenue_explanation
        text expense_explanation
        text breakeven_explanation "offerings with a capacity"
        decimal indirect_share_percent "its programs' MTDC / every program's"
        int breakeven_revenue_cents "at break even, or at capacity with none"
        int breakeven_costs_cents
        int short_revenue_cents "at one fewer"
        int short_costs_cents
        uuid term_id "for program_area_term; null is no term"
        string term_name
        date term_starts_on
    }
    plan_result_bonuses {
        uuid financial_plan_id FK
        uuid plan_id FK "the plan that pays it"
        uuid bonus_owner_id
        string name "the role"
        uuid term_id "null is no term, on the year"
        string term_name
        date term_starts_on
        decimal bonus_rate "its programs' one rate, or null when they differ"
        int net_cents "its programs' bonus bases"
        int bonus_cents
        text bonus_explanation
        uuid program_area_id "null when its products span areas"
    }
    plan_result_bonus_programs {
        uuid financial_plan_id FK
        uuid plan_id FK
        uuid bonus_id FK
        uuid product_id "the program"
        int revenue_cents
        int direct_cents "as its base counts them"
        int bonus_mtdc_cents "MTDC less the owner's salary and its taxes"
        decimal shared_cost_rate
        int shared_cents
        int base_cents
        int bonus_cents "its part of the bonus"
        text shared_explanation
        text bonus_explanation
        int owner_pay_cents "the owner's salary and its taxes"
        decimal share_percent "its base / every base above zero"
    }
    plan_result_bonus_lines {
        uuid financial_plan_id FK
        uuid plan_id FK
        uuid bonus_id FK
        uuid line_id FK "null for shared costs with no indirect cost lines"
        uuid offering_id "the offering whose shared costs, when no line"
        int counted_cents "an indirect cost's part of the shared costs"
        text counted_explanation
        text left_out_explanation
        string left_out_reason "scholarship|owner_pay|owner_pay_taxes|indirect_costs|bonus"
        uuid shared_cost_id FK
        uuid bonus_program_id FK
        decimal share_percent
        decimal share_basis
        int rounding_cents
    }
    plan_result_positions {
        uuid financial_plan_id FK
        uuid position_id
        string name
        int salary_cents
        decimal salaried_coaching_hours
        int salaried_coaching_cents
        decimal hourly_coaching_hours
        int hourly_coaching_cents
        decimal booking_hours
        int booking_cents
        int bonus_cents
        int total_pay_cents
        text total_pay_explanation
        int payroll_tax_cents
        decimal double_booked_hours
        int double_booked_dates
    }
    plan_result_capital {
        uuid financial_plan_id FK
        int rank
        uuid item_id
        string name
        int amount_cents
        int running_cents "this and everything above it"
        boolean funded "the year's money covers it"
    }
    plan_result_warnings {
        uuid financial_plan_id FK
        uuid plan_id FK "the plan it's about"
        string code
        text message
        string subject_id
        date date "the date it's about"
        string category "allocation|data"
        string severity "warning|error"
    }
```

The `frozen-plans` hook runs the engine on the plans a Financial Plan holds and writes its results. Since a Financial Plan holds every plan it counts, the organization's totals are right.

A draft's results are worked out again after each change to what they come from, wherever it was made: the app, the Data Studio, or MCP. That's one of its plans, a row in one, or the catalog and organization the engine reads, which changes every draft's. A draft reads a catalog offering or session only through its plan offerings, so a write to one changes only the drafts of its offerings' years, and any other draft that plans them ([cyc-seattle/platform#426](https://github.com/cyc-seattle/platform/issues/426)). Directus runs the hook's actions after it commits a write. The hook waits until a draft's writes have stopped for a second, or 10 seconds after the first, so a burst of them, such as an agent's over MCP, costs one run. A write to the catalog or an organization, which changes every draft, waits until writes stop for 30 seconds, or 2 minutes after the first, since a backfill or a sync makes many; a write to a draft's own plans in that time keeps its shorter wait. It runs one draft at a time, with the engine on a worker thread, so a long calculation doesn't hold up Directus's other requests. It replaces the draft's results in one transaction, under the locks a freeze takes, so readers see the old results or the new, never a mix. If that fails, it clears them, so no stale numbers look current, and logs why. When Directus starts, and again after each schema apply, it works out the results of every draft that has none from the engine it runs: those another engine worked out, such as before a deploy, and those with none, such as those a migration cleared. The deploy applies the schema after Directus starts, so a draft whose results need a column the apply adds fails until then. A write that skips Directus's actions, such as SQL, leaves a draft's results as they were until its next change; `calculated_at` says when they were worked out.

Each `plan_results` row records, in `platform_version`, the engine that worked it out, draft or frozen: the `@cyc-seattle/platform` release Directus runs, from its latest `v*` tag, and a hash of the engine's code, such as `3.0.0+engine.4bf7ee983f42`. The release job tags a merge before it deploys, so the release is the one that ships the engine. The hash marks a changed engine whatever the release. `GET /frozen-plans/engine` answers any signed-in user with the engine Directus runs now. A draft whose results came from another engine's hash, or from before results recorded one, shows that in Sail Team until they're worked out again, and every plan shows the release that worked its results out. A frozen plan's results never change, so they keep the engine that froze them. Anyone who may edit the Financial Plan can have them worked out again with `POST /frozen-plans/drafts/<Financial Plan id>/results`, which answers once they're written. It refuses a frozen one.

Freezing a Financial Plan clears its draft results in the same statement, and the hook works them out again a moment after the freeze answers, recording its engine on them. Then they never change.

`plan_results` holds the organization's totals, with no dimension in their names: revenue, net of cost of goods sold, expenses, the change in net assets, capital purchases and the net change in cash. It also holds the year's indirect costs, every program offering's MTDC and the indirect cost rate they make, which results calculated before [cyc-seattle/platform#498](https://github.com/cyc-seattle/platform/issues/498) have empty. Breakdowns, such as revenue by source or expenses by function, come from the lines. Results calculated before cyc-seattle/platform#478 kept their totals, added together. Each line and P&L row names, in `plan_id`, the plan that holds what it's charged to: an offering goes with its own plan, and a product or program area with that area's Program Plan. Everything else, including pools and the organization, goes with the Operations Plan. So one Program Plan's P&L, with its wages, powerboats and indirect costs, is one filter. A warning names the plan it's about, if there is one, and the date. Its `category` is `allocation` when the blocks break a limit or run on a closed day, and `data` when a row is missing or wrong ([Warnings](planning-engine.md#warnings)). Its `severity` is `error` when the plan can't run as allocated for the sailors expected, and otherwise `warning`. A program area's P&L by term goes with the area's Program Plan, and a bonus with the plan that pays it. Each P&L by term and each bonus keeps its term's name and first day, as they were when it was worked out. Positions are the whole calculation's. The hook writes `plan_results` last, so a Financial Plan that has it has all its results. If the engine fails, it stays frozen with no results, and the hook logs why. An admin can fill them in with `POST /frozen-plans/results/<Financial Plan id>`. If copying a parent fails, `POST /frozen-plans/copy/<Financial Plan id>` tries again, and does nothing for one that already has plans.

Only the hook writes results. Its filter refuses any write to them through the API, even an admin's, and the triggers refuse a result row unless the hook's transaction has set `cyc.writing_results`, and the Financial Plan has no results yet. They refuse to delete a draft's results without it too, apart from the delete of the draft, or of one of its plans, taking its results with it. No result row is ever changed, and a frozen one's are never deleted, but for one backfill. Anyone with a Plan policy can see them, a draft's the same way as a frozen one's. A draft with no `plan_results` row is still being worked out, or the engine failed on it.

Each result row stores the values its amount is calculated from, never text to parse
([cyc-seattle/platform#554](https://github.com/cyc-seattle/platform/issues/554)). `calculated_as` says whether a
line is entered, a quantity at a rate, a percent of an amount, or a share. A share names its whole: a
`plan_result_shared_costs` row, a position's salary (`position_result_id`, by hours out of its coaching and booking
hours), or a program's part of a bonus (`bonus_program_id`, by revenue out of its `revenue_cents`). On a bonus base's
row or a shared cost, `bonus_program_id` names the program whose shared costs it's a share of, by bonus MTDC. A shared
cost says what its shares are by, and their total. `line_kind` is the line's kind, the same on every offering, which
an app groups lines by to add them up across offerings. [Values](planning-engine.md#values) has the rules. Results
calculated before them have only the text. When Directus starts, and after each schema apply, the hook gives the
results of each frozen Financial Plan and checkpoint from before them the values the engine it runs calculates, but
only on a row whose stored amounts it gives exactly, and a share only when its whole matches too. It adds a shared cost
only when every share of it matched and they add up to it. It changes no amount, turns each table's trigger off for
just its write, and marks the plan checked in `values_checked_at`, whatever matched, so it checks each plan once. A row
that didn't match keeps only its text. New results have `values_checked_at` from when they're worked out.

Each result line's `line_name` says in plain words what it is, such as "Coach wages" or "Payroll tax". `line` is the engine's name for it. An offering's indirect costs, and any left on the organization, name their pool in `pool_id`, so nothing reads it from a name. Like a result's other ids of plan rows, it has no foreign key, so deleting a draft's pool never has to change its results, which only the hook writes. Results calculated before it have it from their line keys, and keep the names they were calculated with.

### The plan-to-catalog sync

After the board approves a Financial Plan, a Catalog Writer brings it into the catalog with a sync
([cyc-seattle/platform#395](https://github.com/cyc-seattle/platform/issues/395)). `catalogDifference` in
`@cyc-seattle/platform/planning` works out what to change; Sail Team shows it, and writes what the person ticks,
with their own access.

- It reads the Financial Plan in force for a year, the whole of it, and refuses a draft, so the catalog never
  takes numbers the board didn't approve.
- Terms come first ([cyc-seattle/platform#457](https://github.com/cyc-seattle/platform/issues/457)). A plan term finds
  its catalog term by `term_id`, else by its year and name. One the catalog lacks is a make, with its dates. A found
  one is a link, if the plan term has no `term_id` yet, or one to a term of another year or name, such as after a
  rename, and shows each date the plan changes. Applying a make or link
  writes the catalog term's id back to the term with that name in every Financial Plan for the year.
- It makes the actuals the plan has none of yet ([cyc-seattle/platform#430](https://github.com/cyc-seattle/platform/issues/430)).
  Planned sessions with no `session_id` and the same name and dates, one in each Program Plan, make one catalog
  session, in the Clubspot camp the person applying picks, or in none. If the catalog already has one live session with
  that name and those dates, such as one the Clubspot sync made, they link to it instead.
- Each plan offering with no `offering_id` makes a catalog offering of its product in its planned session's catalog
  session, in its plan offering's term's catalog term, with the plan's capacity, price, schedule and activities. If that session already has one live catalog
  offering of the product that no plan offering in force plans, it links to it instead. One with no product, no
  planned session, or a term the plan in force's Operations Plan doesn't have can't be made, and is listed.
- Applying a make or link writes the actual's id back to the planned row, and to the same planned row in every
  Financial Plan for the year: `samePlannedRows` follows `copied_from_id` both ways, through any number of copies.
- For each catalog session a planned session links to, it shows its `name`, `starts_on` and `ends_on` the plan gives
  another value. If the planned sessions that link to one catalog session disagree, it shows them all, and nothing
  can be applied to that session until the plans agree.
- For each catalog offering a plan offering plans, it shows its `capacity` and `price_cents` the plan gives another
  value, and its term, when it isn't its plan offering's term's catalog term.
- It shows the offering's schedule, compared whole: each weekday with a plan activity in at least half the weeks
  that have any, at the start and end most of them share there, the earlier on a tie. Travel days and activities
  without both times don't count.
- It matches plan activities to the catalog offering's activities by date and start time. One the catalog lacks is
  an add, a different end time a change, and a catalog activity the plan lacks an archive. An archived catalog
  activity the plan still has comes back. A plan activity without both times is skipped, and listed.
- A catalog offering some Financial Plan for the year plans, archived ones included, but the plan in force
  doesn't, is an archive. One with registrations shows how many.
- It puts the catalog's activities in the same `activity_blocks` as the plan's `plan_activity_blocks`
  ([cyc-seattle/platform#430](https://github.com/cyc-seattle/platform/issues/430)). A plan block's catalog activities
  are its plan activities' matches above, so one whose catalog activity isn't made yet is left out until it is. Each
  plan block takes the catalog block on its date that holds the most of them, one each, and shows its name, an
  archived one coming back, and the activities to move in or out. With none, it makes one. A live catalog block that
  holds an activity of an offering a Financial Plan for the year plans, and that no plan block takes, is an archive. A
  plan block with an activity on another day is a warning. Staff and boat counts stay in the plan.
- Nothing is kept between syncs: a difference shows every time until the plan and the catalog agree.

### Actuals

```mermaid
erDiagram
    accounts ||--o{ actuals : "booked to"

    actuals {
        string cost_center_type
        uuid cost_center_id
        uuid account_id FK
        string function
        date month
        int amount_cents
        string source "qbo|clubspot"
    }
```

Actuals are what QuickBooks and Clubspot recorded. To compare them with a plan, add up a plan year's actuals and compare them with the engine's lines for the same cost centers and accounts.
