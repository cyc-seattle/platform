---
tags: [architecture, planning]
---

## Planning: engine

The planning engine calculates a plan's P&L for one year from the plan's rows in
[the planning schema](planning-schema.md). It's part of `@cyc-seattle/platform`, imported as
`@cyc-seattle/platform/planning`. It doesn't read from or save to the database: an app or an agent
loads the rows, calls `computePlan`, and shows the answer. The `frozen-plans` hook runs the engine
deployed with `backend` and stores each Financial Plan's results
([docs/planning-schema.md](planning-schema.md#a-financial-plans-results)): a draft's again after
each change to it, and a frozen one's when it's frozen. Each records which version of the engine
calculated it. When Directus starts with a new engine, it works out every draft's again, and leaves
the frozen ones as they were. So an app reads a Financial Plan's P&L from its results, and needn't run the engine itself.

```ts
import { computePlan, perDay, perSailorDay } from "@cyc-seattle/platform/planning";

const { lines, pnl, organization, activities, positions, warnings } = computePlan(data);
```

`data` holds the catalog, the organization, and every row of the plans being calculated,
named as the schema names them, plus:

- `fiscal_year`, the plan year. Fiscal year 2027 ends in calendar year 2027 and starts in the
  organization's `fiscal_year_start_month`.
- `staff_roles` and `staff_levels`: the [staff levels](hr-schema.md), whose names the engine gives
  labor lines. A plan row names its level by `staff_level_id`, and the Operations Plan's
  `plan_staff_levels` gives each level's rate.
- `offerings`: the catalog offerings the plans' offerings became. A plan offering's product is its own
  `product_id`, and its name is its planned session's, through `plan_session_id`
  (cyc-seattle/platform#430). One with neither takes them from its catalog offering, through
  `offering_id`. One with no product anywhere has none, and its revenue is left out with a warning.
- `assets` and `boats`: the asset list, which says how many boats of each class, sailboats and
  powerboats, the organization has on each day.
- `plans`: the plans being calculated, so the engine can tell which plan each row is in.

Planners enter each of these in the plans ([docs/planning-schema.md](planning-schema.md)):

- `fiscal_year` and the organization are the Financial Plan's own `fiscal_year` and
  `organization_id`.
- The plans are the ones a Financial Plan holds: its Operations Plan and each of its Program
  Plans. A Program Plan's row that names an Operations Plan row, such as an offering's `term_id`,
  names it by its `id`.
- The indirect cost pools and the bonuses are in the Operations Plan, and the programs in the Program Plans, so the
  organization's totals count every plan in the Financial Plan.
- The catalog is read as it is now. A frozen Financial Plan doesn't copy it, so recalculating an old
  one uses today's catalog.

It returns:

- `lines`: every cost and revenue line for the year, on its offering, product, program area, pool or
  the organization, by account. Amounts are positive cents; the account's type
  says whether it's revenue or expense. Each has a `line_key`, and a `line_name` that says in plain words what it is.
  See [Line names](#line-names). Each also has its `explanation`. See [Explanations](#explanations).
- `pnl`: each offering's revenue, costs by account, and net, then each product's and each program
  area's, which add up their offerings. Each also has its MTDC, enrollment, days, sailor-days and activity hours.
  An offering's also has its `capacity`, `allocated_capacity` and `breakeven_enrollment`. See
  [A full program](#a-full-program).
  Last come each program area's terms. See [Terms](#terms).
- `bonuses`: each bonus owner's bonus base and bonus in each term. See [Bonuses](#bonuses).
- `bonus_programs` and `bonus_lines`: each bonus's programs, and what its base counts of each line on its offerings.
  See [What a bonus base counts](#what-a-bonus-base-counts).
- `organization`: the organization's year. See [The organization's totals](#the-organizations-totals).
- `perDay(p)` and `perSailorDay(p)`: an offering's, product's or area's P&L for one day it runs, and
  for one sailor on one day.
- `activities`: each activity, with its block, its staff and boats, every provider's, and its share of
  those on its block's activities with no offering.
- `positions`: each salaried position's year. See [Salaried positions](#salaried-positions).
- `capital`: the planned purchases in rank order. See [Capital](#capital).
- `warnings`: what breaks a limit, and anything the engine had to skip or couldn't price. See
  [Warnings](#warnings).

## Modelling over MCP

An AI working over Directus's MCP server can change a draft's rows but can't run the engine. It
doesn't need to. Change the draft's inputs, wait about a second, then read the draft's
`plan_results` and `plan_result_*` rows, filtered on its `financial_plan_id`. `plan_results.calculated_at`
says when they were worked out, so a time before the last change means they aren't in yet. A draft
with no `plan_results` row is still being worked out, or the engine failed on it. Anyone with a
Plan policy can read them.

## Terms

[The glossary](glossary.md) defines every term, and the standard it comes from. The ones this page leans on:

- **Indirect cost pool:** a group of indirect costs, such as Management and general or program admin.
- **MTDC** (modified total direct costs): an offering's direct costs, less those on accounts excluded from MTDC.
- **Indirect cost rate:** the year's indirect costs ÷ every program offering's MTDC. The engine works it out; no one
  sets it.
- **Shared cost rate:** a set charge on a program's bonus direct costs that its bonus base takes in place of its indirect costs, set
  for each bonus owner and program in the Operations Plan.
- **Shared costs:** the shared cost rate × a program's bonus direct costs: its direct costs before the bonus, less
  scholarships and the bonus owner's own salary and its taxes. They're only in a bonus base, and are
  never booked.

## Order

1. **Activities.** The plan year's activities, with their times.
2. **Staff and boats.** The engine costs each activity's staff and boats, and checks them against
   the program settings and the fleet.
3. **Revenue**, with COGS and the charges set as a share of revenue.
4. **Lines.** Budget lines, capital items, labor lines and salaried positions. Costs on a product or area are divided among
   its offerings last, once every offering's own costs are in.
5. **Payroll taxes** on every wage and paid hour.
6. **Bonuses**, with their taxes on wages, each on its programs' bonus bases.
7. **Indirect costs**, allocated to the program offerings by their share of MTDC, bonuses included.

## Rules

### The plan year

- All of an offering's revenue and costs go in its plan's year, whatever its dates. A winter
  offering from December to March sits whole in one plan, normally the year most of its sessions
  fall in ([cyc-seattle/platform#252](https://github.com/cyc-seattle/platform/issues/252)). The
  organization books on a cash basis, so the books may record its fees and wages a year apart from
  the plan; budget-against-actuals tracking deals with that, not the plan.
- The engine checks coaches and boats only across the blocks of one Financial Plan, so a block in
  late December of one plan and a block in January of the next aren't checked against each other.
- Each staff level, salaried position and boat class has one rate for the year.
- Each cost the engine calculates (coach wages, salaries, payroll tax, powerboats, boat maintenance,
  boat charters (`resources`), what other providers charge for their boats, and COGS) is recorded in the account set for it in
  `organization_cost_accounts`. If no account is set, the engine leaves that cost out and shows a
  warning.

### Activities

- An activity is paid from `start_time` to `end_time`. One that ends before it starts runs past
  midnight. Setup, clean up and travel are activities of their own, of kinds `setup`, `clean_up` and
  `travel` ([cyc-seattle/platform#471](https://github.com/cyc-seattle/platform/issues/471)).
- An activity's boats are out from its start to its end, and on the water from its `on_water_start_time` to its
  `on_water_end_time`, within its own times, such as 5:00-7:00 pm for a 4:30-7:30 pm practice
  (cyc-seattle/platform#538). An activity with neither isn't on the water, such as an overnight whose boats sit at
  anchor (cyc-seattle/platform#544). The database refuses only one. On an activity that runs past midnight, an
  on-water time before its start is after midnight. Times outside the activity's, or that don't end after they
  start, warn (`on_water_outside_activity`), and only the part within the activity counts. An activity with no
  times has its boats out all day, and costs nothing.
- Staff are paid for, and counted over, the activity's whole time: for `short_of_staff` and a salaried position's
  double-booking. The organization's boats cost their fuel and upkeep only while they're on the water. The counts of
  boats out at once use the activity's whole time: `over_inventory_boats`, `short_of_boats` and its spare boats
  standing in, and a provider's day rate. `short_of_powerboats` counts only the sailboats on the water.
- An activity with no offering is its block's, and the block's offerings share its costs. One in no
  block costs nothing, and the engine warns (`activity_without_offering`).
- A block with no offerings, such as camp setup the week before Summer camps start, is paid for by its
  `program_area_id` (cyc-seattle/platform#542). Its activities' staff wages, boats, provider days and costs are each a
  line on the area named for the block, such as "Camp Setup: Coach wages", divided among the area's offerings by MTDC
  like a budget or labor line on it (see [Budget and labor lines](#budget-and-labor-lines)). Its activities make no
  offering's days or activity hours. A block with no offerings and no area costs nothing, and the engine warns
  (`block_without_payer`). A block with offerings shares its costs among them, and ignores its area, with a warning
  (`block_area_ignored`).
- An offering's days are the dates it has an activity other than travel, setup or clean up. Its
  sailor-days are its enrollment × its days.
- An offering's activity hours (`activity_hours`) are the time, start to end, of its activities, and of every
  activity its blocks' offerings share, other than travel, setup and clean up, to the hundredth of an hour, with or
  without boats. Time ashore is still programming, so money per hour divides by these, not by time on the water.
  Each offering in a block counts a shared activity's whole time. A product's, program area's and term's add up
  their offerings'.
- The engine warns about an offering's activity, other than travel, setup or clean up, on one of the
  Operations Plan's `plan_closed_dates`. It still counts it. A closed day in a program area's plan is
  ignored, with a warning.

### Staff and boats

The engine never works out how many coaches or boats an activity needs: the planner, or their AI,
decides that from the program settings and the planner's notes, and writes it on the activities
([cyc-seattle/platform#149](https://github.com/cyc-seattle/platform/issues/149)). An activity costs
everything it's given, however many participants are expected
([cyc-seattle/platform#287](https://github.com/cyc-seattle/platform/issues/287)). The checks make
sure the organization has the boats for every offering to run full
([cyc-seattle/platform#294](https://github.com/cyc-seattle/platform/issues/294)), that there are the
staff the participants expected need, and that enough powerboats are on the water for the sailboats there.

A block is the activities on one date whose offerings share the costs of the ones with no offering,
such as Summer Camp's setup, clean up and powerboats on July 13.

- Enrollment, the sailors expected, is a whole number of kids: `target_enrollment`, or none when it's
  empty. Kids who join or leave partway through aren't counted. Revenue and
  every cost set per sailor use it, and it splits the costs a block's offerings share.
- An offering's capacity, the most enrollments it takes, is its `capacity`, or its target enrollment when it has
  none. The checks use it.
- Not every sailor in a block is on the water at once: a block's `on_water_cap` is the most that are, and its
  `on_water_share` the share that are, such as 0.6 for 60%
  ([cyc-seattle/platform#496](https://github.com/cyc-seattle/platform/issues/496)). With both, the smaller counts.
  With neither, every sailor is. A share is rounded up to whole sailors, and the sailors on the water are split
  among the block's offerings by their sailors, in whole sailors, the largest remainders first. The checks of
  seats, sailboats, staff and powerboats count only the sailors on the water, both those expected and with
  every offering full. Enrollment, revenue, and how a block's costs are split don't change.
- Each staff row is paid for its times, and each boat row is out for its times (see [Activities](#activities)).
- An activity with an offering is costed to it. The costs of one with no offering are split among its
  block's offerings by their enrollment, each offering counted once, or evenly if none has any. An
  offering with several activities in the block splits its share among them.
- Staff at a level cost `count` × their row's hours × the level's `hourly_rate_cents`. Volunteers cost
  nothing.
- A salaried position on an activity with `pay` `salary`, the default, is charged its share of the
  salary by its hours there (see [Salaried positions](#salaried-positions)). With `hourly`, it's paid
  by the hour, on top of the salary, at its own `hourly_coaching_rate_cents`. With no rate of its own,
  those hours cost nothing, and the engine warns.
- A boat row's provider, one of the Operations Plan's `plan_boat_providers`, says who supplies its boats
  (cyc-seattle/platform#532). The organization's boats are those whose provider is `owned_by_organization`; every
  other provider's, such as a charter company's, the participants' own, or a regatta host's, are another provider's.
- The organization's boats cost `count` × their row's hours × their class's
  (`fuel_per_hour_cents` + `maintenance_per_boat_hour_cents`), booked to the class's `account_id`,
  such as the Powerboats account for RIBs, or else to boat maintenance. Another provider's boats cost no upkeep.
- A provider's boats of a class with a rate in `plan_boat_provider_rates` cost its `per_day_cents` once a day: for
  the most of them out at once that day, while their activities are on the water, shared among the activities that use them by how many each does. A
  RIB from a charter company for a morning activity and an afternoon one is one day. It's a rental, so it's left out
  of MTDC, and it's booked to boat charters (`resources`). A class the provider has no rate for costs nothing.
- An activity's costs (`plan_activity_costs`), such as airfare, lodging, miles, an entry fee or food, are each a
  line named for it: its `quantity` at one of the year's rates (`plan_rates`), booked to the rate's account, such
  as "$900.00 = 6 nights × $150.00 Lodging, a night", or else the whole `amount_cents` the planner enters, on its own
  `account_id`. The engine doesn't count people for them: the planner works out the number, such as 3 nights for
  2 staff, 6. A cost at a rate the Operations Plan doesn't have warns (`unknown_rate`), and so does one with
  neither a rate nor an amount and account (`cost_without_amount`); each costs nothing.
  They're split like its staff and boats, and count toward MTDC as their account says. A cost on an activity
  with no offering, in a block with no offering to pay for it, costs nothing, and the engine warns
  (`cost_without_offerings`). Trips, `plan_trips`, are gone
  ([cyc-seattle/platform#477](https://github.com/cyc-seattle/platform/issues/477)).

### A full program

- An offering's `allocated_capacity` is the most participants its activities' boats can seat. An
  activity's seats are Σ (boats, every provider's, × the
  class's `max_capacity`), if it uses boats; a powerboat's class takes 0. In each block, or alone
  for an activity in none, where an activity uses boats: the most seats of the offering's own
  activities, plus what the most seats of an activity with no offering leave once every other
  offering at its capacity has filled its own. Coaches don't limit it, since more can always be hired.
  It's the fewest over its blocks, and null when none of them use boats. It can be more than its
  capacity. In a block with a cap or share of sailors on the water, the seats need seat only those: it's the
  most the offering can enroll, with every other offering at its capacity, whose sailors on the water are
  seated. A block whose seats seat its sailors on the water however many sign up, such as 24 seats under a cap
  of 24, doesn't limit it, so it's null when no other block does.
- Its `breakeven_enrollment` is the fewest sailors, from 1 up to its `capacity`, at which its net after
  indirect costs is zero or more. The engine recalculates only the offering's slice: it, its
  activities with their costs, its own lines, and its blocks with the activities that share them, less, for a
  program, the year's indirect cost rate, as planned, × the slice's MTDC at n sailors. Its net at n sailors is the
  slice's net at n, plus its planned net less the slice's net at its enrollment, so bonuses and anything else outside the
  slice stay as planned. Staff and boats are what they're given, so each more sailor adds the same
  revenue and less and less of the costs it shares, and once the offering pays for itself, more sailors still do.
  So the engine tries 1, then its `capacity`, then halves the range between them, and leaves out the checks
  that only warn. It's null when the offering doesn't cover its costs even when full, or has no `capacity`.
- An offering whose `target_enrollment` is more than its `capacity` gets a data error, naming it in
  `subject_id` (`target_above_capacity`): "2027 Summer Opti Race Team's target is 12, more than its capacity of
  10."
- An offering with a `capacity` gets a data warning, naming it in `subject_id`, when its
  `breakeven_enrollment` is more than its enrollment (`breakeven_above_target`), or null
  (`never_breaks_even`).
- An offering planned twice in a Financial Plan, by two plan offerings with one catalog offering, gets a
  data warning on each (`offering_planned_twice`). Each still counts. Plan offerings with no catalog
  offering yet are never planned twice.

### Warnings

Each warning has a `code`, a `message`, and a `category`. When it's about one plan or one date,
it names them in `plan_id` and `date`. Its `severity` is `error` when the plan can't run as allocated
for the sailors expected, and otherwise `warning`, such as too few boats if every offering fills
(cyc-seattle/platform#313). A warning about a row that's given once for each plan, such as a program with no settings, names the first date it's seen on. Any other warning is given on each date it happens, even with the same message. `allocation` warnings say the blocks break a limit or run on
a closed day; the rest are `data`, a row that's missing or wrong. The engine still costs what it's
given.

A message gives only the detail, in a few plain words, since the warning already gives its plan and
date, and Sail Team names each code: "Tue June 22, 9:00 am-4:00 pm: Summer Camp needs 2 staff. It has 1.", or "Tue
June 22, 9:30 am-3:30 pm: 8 powerboats out at once. CSC has 6.".

A warning about a block's staff, boats or powerboats (`boats_seat_too_few`, `short_of_staff` and the
`short_of_powerboats` error) is about one block on one date. It names the block, never a list of
offerings, and gives the block's id in `subject_id`, so Sail Team shows it on the block. An activity in no block is a
block of its own: the warning names its offering and gives the activity's id. One that counts the organization's
boats, which every block out at once shares (`over_inventory_boats`, `short_of_boats` and the `short_of_powerboats`
warning), is the organization's, one for each date and class, and names no block or offering: "Tue June 22, 9:00
am-4:00 pm: 8 powerboats needed if every program fills. CSC has 6." Its `subject_id` is what's short: the boat
class's id, or `powerboats`. Sail Team shows it beside the date, where the blocks out that day are. A message never
joins a list of names that can grow.

A message names an offering by its full name: its term, its program, and its session where the
program has more than one offering in that term, such as "2026 Summer Guppies · Week 4", "2026 Fall J Pod", or "2026
Merchandise" (`offeringNames` in `src/planning/names.ts`). Each sentence ends with a period.
Messages follow the `ui-copy` skill from
[`cyc-seattle/agent-skills`](https://github.com/cyc-seattle/agent-skills).

Allocation warnings:

- `over_inventory_boats`: more of the organization's boats of one class out at once on a date than
  the boats of that class, sail or power, it has that day: those on the asset list acquired on or
  before it, or with no acquired date, and not yet disposed of. Every class with a `max_capacity` of
  0, such as a RIB or a support boat, is a powerboat, and powerboats are counted together, since
  any can stand in for another. A sailboat class out beyond what the organization has is covered by spare
  boats of another class that a program in the block can sail, its catalog program's `boat_classes`:
  those the organization has that day, less the most of them out at once that day, and less those
  already standing in. Each seats its own `max_capacity`, an activity lends out no more seats than its own
  boats of the class take, and it still pays for the class it's given. Other providers' boats
  don't count. Each boat row is out for its times; one on an activity with no times is out all day. The message
  gives the most out at once, and when: from the moment that many are first out until fewer are. "Tue June 22,
  9:30 am-3:30 pm: 8 powerboats out at once. CSC has 6."
- Results frozen before boats were counted by class may also have `over_inventory_resource`, for
  RIBs and other equipment.
- Results worked out before cyc-seattle/platform#313 may have `unallocated_activity`, for an activity
  with no staff. The engine no longer checks it: a program such as open boating runs without staff.
- `short_of_boats`: too few of the organization's sailboats of one class on a date for every
  offering to run full, when the boats given aren't already more than it has
  (`over_inventory_boats`). It's an error when they're too few even for the sailors expected: each
  offering's enrollment in place of its max. For each activity that uses boats, with every
  offering at its capacity:
  - Its sailboats, the classes with a `max_capacity` above 0, are the organization's it's given. If
    their seats, with other providers' boats, are fewer than the
    participants it seats (its offering's, or for one with no offering, those its block's own
    activities don't), the
    seats it's short come in the fewest more of the organization's boats: of its class it's given that seats
    the most, of those, the one it's given most of, and then the one the organization has most of that day.
    Only an activity given none of the organization's sailboats grows another provider's class instead. Seats
    count across classes, so an activity with a Harpoon and a Venture that's 4 short needs 1 more
    Harpoon, not 1 more of each (cyc-seattle/platform#313). An offering's own activity isn't scaled
    when an activity with no offering in its block has sailboats to seat the rest.
  - Other providers' boats stay as given, so the organization's own boats make up the rest.
  - Each row's boats are out for its times. Boats a class needs beyond those its rows give are out whenever one of
    the activity's rows of the class is.

  The most of a class the activities need at once on a date, counted as for `over_inventory_boats`, is
  checked against the boats of that class the organization has that day. Spare boats of a class its programs can sail
  stand in, as for `over_inventory_boats`, counted against the most of them needed at once, but each seats no
  more than the participants of the programs that can sail it, less the seats of it the block is given: a
  block's K Pod can take C420s that its L Pod can't sail. A class it has none of
  that day isn't checked, since another provider can supply more. Powerboats have a check of their own,
  `short_of_powerboats`. Qualifications aren't checked (#208). The message gives the most needed at once, and
  when, as for `over_inventory_boats`: "Tue July 13, 9:00 am-12:00 pm: 12 Sailqubes needed if every program fills.
  CSC has 11.", or for the error, "… 8 Sailqubes needed for the sailors expected. CSC has 6."

- `boats_seat_too_few`, an error: a block's boats seat fewer than its participants expected on the water, though
  the organization may have more. The other boat checks assume a block gets more of the boats it's given, but
  the P&L costs only those. Seats count every provider's boats × the class's `max_capacity`. An offering's own
  activities seat only its participants, so one team's boats, from any provider, never seat another's. When the block has a shared activity with
  sailboats, its seats take any offering's participants its own activities don't, and the error names the
  block: "Doublehanded Practice's boats seat 24 of the 39 sailors expected." Otherwise it names each offering
  short: "Opti Race and Development: 2027 Spring Opti Development Race Team's boats seat 2 of the 10 sailors
  expected." With a cap or share, it says "sailors on the water" in place of "sailors expected". A block given no
  sailboats yet isn't checked.
- `short_of_staff`, an error: at some moment, a block's activities under way have fewer staff than
  the participants expected on the water then need: Σ (each of their offerings' sailors on the water ÷ its program's
  `sailors_per_coach`), rounded up. Every staff row on them counts, at any level or a salaried
  position. Travel, setup and clean up need none. Staff are hired to match enrollment, so there's no
  check of every offering at its capacity. A program with no `sailors_per_coach` needs none.
- `short_of_powerboats`: too few powerboats on the water for the sailboats there, each activity's boats on the water
  for its on-water times, and none on one without them. At each moment, a block's activities on the water then need Σ (each one's sailboats ÷ its programs'
  `sailboats_per_powerboat`), rounded up. An activity with more than one program, one with no
  offering, uses the lowest number of them. An activity's sailboats are:
  - for the error, the fewest it's given that seat the participants expected: other providers'
    boats first, then the organization's class that seats the most, and more of that class if
    they're still too few. A block's powerboats watch only its own sailboats, since the plan doesn't say where
    a block is, so it's short when they need more than the powerboats the block is given, every provider's;
  - for the warning, with every offering at its capacity, every sailboat it's given, every provider's,
    and more as `short_of_boats` adds. The organization's powerboats given grow
    with enrollment, as staff do, so every block out at once is counted together, and it's short only when
    they need more than the powerboats the organization has that day and other providers' given. A date
    with more of the organization's powerboats given than it has gets `over_inventory_boats` instead, which
    already says it's short.

  The powerboats given still set what the activities pay. A program with no `sailboats_per_powerboat`
  needs none, with a `no_sailboats_per_powerboat` data warning.

  Each warning about staff or powerboats names the day and the times of day that are short, and what's
  short. The error names the block, and lists each class of its sailboats at each number per powerboat, and
  the powerboats they need, at the moment the most are needed: "Mon March 1, 4:00 pm-6:30 pm: Opti Practice
  needs 3 powerboats and has 2: 10 SailQubes at 8 per powerboat (1.25) and 8 Optis at 10 per powerboat (0.8)."
  The warning is the organization's, and gives how many it has, and other providers' powerboats given: "4
  powerboats needed if every program fills. CSC has 2, and 1 more is given." A span of a day is the time
  that's short, joined while it's short without a break, with the most needed in it. One about staff: "Tue
  July 13, 9:00 am-12:00 pm: Summer Camp needs 2 staff. It has 1."

- Results worked out before cyc-seattle/platform#539 count boats out for their activity's whole time, and each boat's
  upkeep for its activity's minutes on the water, which `cyc0063` made its on-water times. Results worked out from #539 until #538 count each staff and boat row
  for its own times, and may have `allocation_outside_activity`, about a row's times outside its activity's. Results
  worked out from #538 until #544 count an activity's boats out only while on the water, and empty on-water times as
  its whole time.
- Results worked out before cyc-seattle/platform#535 name no block in `subject_id`, but "boats", "staff",
  "powerboats" or a boat class. Their `short_of_powerboats` counts every block's powerboats on the water at once,
  and a run of days short the same way is one warning, dated its first day. Results worked out from #535 until
  cyc-seattle/platform#537 give `over_inventory_boats`, `short_of_boats` and the `short_of_powerboats` warning on
  each block out, with its part and the other blocks' together: "Summer Camp needs 7 powerboats when full, and
  other blocks 1 more. CSC has 6."
- Results worked out before `short_of_powerboats` may have a `short_of_boats` about powerboats,
  which needed one for each coach. Results worked out before cyc-seattle/platform#471 may have a
  `short_of_staff` warning "when full", and a `short_of_powerboats` warning "when full" against the
  powerboats given.

- Results frozen before cyc-seattle/platform#294 may have `over_capacity`, for a block whose coaches
  or boats were too few for every offering at its capacity.
- Results frozen before cyc-seattle/platform#318 may have `no_program_settings`, for a program in a
  block with no staff level or sailors per coach.
- Results worked out before cyc-seattle/platform#323 may have `capacity_below_max`, for an offering
  whose blocks' boats seat fewer sailors than its max. `short_of_boats` covers it, with the organization's spare
  boats counted.
- `position_double_booked`: a salaried position on two activities whose times overlap.
- `closed_date`: an offering's activity, other than travel, setup or clean up, on a closed day.

Data warnings about staff and boats:

- `no_max_capacity`: an activity's boat class with no `max_capacity`. Its boats take no participants and
  aren't scaled.
- `no_sailboats_per_powerboat`: a program with an activity that uses boats and no `sailboats_per_powerboat`.
  It needs no powerboats.
- Results worked out before boat providers (cyc-seattle/platform#532) may have `no_charter_rate`, for chartered
  boats whose class had no charter rate. A class a provider has no rate for is now free. Older results call it
  `no_sailors_per_boat`, and may also have `no_fleet_quantity`, which the engine no longer gives.
- `unknown_staff_level`: an activity's staff, or a labor line, at a staff level with no rate in the
  Operations Plan. They cost nothing.
- `block_without_payer`: a block with no offerings and no program area. Its activities cost nothing.
  `block_area_ignored`: a block with offerings that names a program area, which doesn't pay for it.
- `no_hourly_rate`, `cost_without_offerings`, `unknown_block`,
  `block_date_mismatch`, an activity in a block on another date, and `activity_without_offering`, an
  activity with no offering or block. Results frozen before costs were on activities may also have
  `trip_without_staff`, and `no_rate` about the lodging or mileage rate.
- `on_water_outside_activity`: an activity whose on-water times aren't within its own, or don't end after they
  start. Only the part within the activity counts: "2027 Summer Guppies · Week 2's practice on July 13 has its boats
  on the water 8:00 am-10:00 am, but it's 9:00 am-12:00 pm. Only the time within it counts."
- `no_form_990_line`: a revenue or expense account a line is booked to with no Form 990 line, which reports group
  revenue and expenses by.

### Revenue

- An offering's revenue is its `price_cents`, its fee or price, × its target enrollment.
- COGS is `cogs_rate` × revenue. It's netted from sales (Form 990 Part VIII line 10), so it has no function, and the
  organization's totals take it off revenue.
- A product in a program area books its revenue to the area's account, and one in no area to its
  own. If a product in an area has its own account, and it differs, the engine warns.
- Each of the Operations Plan's `plan_revenue_charges` applies to every offering whose product is one
  of its `product_kinds`: its `rate` × the offering's revenue (price × enrollment), booked to its
  account on the offering. A charge on a revenue account adds revenue, such as the card fees families
  pay. One on an expense account adds a cost, such as scholarships or the card company's fees.
  Charges are figured on revenue before any other charge.

### Budget and labor lines

- A budget line counts only in its `fiscal_year`. Equipment is a cost in the year it's bought.
- A labor line costs its hours × its staff level's rate, and is a wage. A volunteer's rate is $0.
- A cost on a product, or on a program area, is divided among its offerings that year by MTDC. If it
  has no offerings that year, the cost stays where it is and the engine shows a warning.
- A line on Fundraising is the fundraising function, whatever its own or its account's, and is never spread to
  programs. A cost on the organization, which the database refuses but can be left from before it did, is booked
  where it is, with a warning (`expense_on_organization`).
- A budget line is never capital: the database refuses one on an asset account, and refuses making
  an account with budget lines an asset. Capital goes in `plan_capital_items`. A line on an asset
  account from before then is left out, with a warning (`capital_budget_line`).

### Capital

Capital is something lasting the organization buys, such as a powerboat. Planners list it in the
Operations Plan's `plan_capital_items`, each with its `sort`, its rank: 1 is the most needed. Every
item has one: an item added with none goes after the plan's others.

- Each item is a line on its asset account, on the organization, keyed `capital:<item id>`. It
  never reaches a program area or an offering, and never counts toward MTDC. An item on any other
  kind of account is left out, with a warning (`capital_not_asset`).
- `capital` lists the items by `sort`, then name. Each has its
  rank, its amount, its running total (its amount and every item's above it), and whether it's
  covered: whether the change in net assets is at least its running total. So the year's change in net assets buys
  the items in rank order, as far as it goes.

### Program areas and plans

The engine warns about:

- a program with no program area, or another kind of product with one
- an offering in an area plan whose product is in another area, and an offering in the Operations
  Plan whose product is in an area
- a line in a Program Plan that moves a cost off the area's programs (`cost_off_programs`): one charged to an
  indirect cost pool, to Fundraising, or revenue on the organization. A Plan Admin looks these over
  before making a plan active (cyc-seattle/platform#251). The Operations Plan's lines never get
  one, and the engine costs the line as it's given.

### Salaried positions

- A position costs its `annual_salary_cents`. A salary is never priced by the hour.
- Its salary is split over the hours allocated to it, by their own total:

  ```text
  allocated_hours    = salaried_coaching_hours + booked_hours
  cost_of_allocation = annual_salary * hours_of_allocation / allocated_hours
  ```

  Its coaching hours are the hours it spends coaching on a block out of its salary, and its booked hours its
  `plan_salaried_bookings` hours. The allocations get all of the salary, however many or few hours they have. Each
  offering it coached is an allocation of its own, by its hours, so every share is a share of the salary
  ([cyc-seattle/platform#554](https://github.com/cyc-seattle/platform/issues/554)). Its hours on a block a program
  area pays for are coaching hours too, and their share goes to the area, divided among its offerings by MTDC.

- A booking names one of a product, a program area or a pool. A product's or an area's offerings share it by MTDC,
  as they share any cost on it (see [Budget and labor lines](#budget-and-labor-lines)). Hours for management and general are booked to its pool. A booking
  that names none, or more than one, is left out with a warning (`booking_cost_center`).
- A position with no hours allocated has nothing to split by. Its salary stays on the organization, with an error
  (`salary_not_allocated`).

`positions` gives each position's year:

- its salary
- the hours it coached out of its salary, and what they charged
- the hours it coached by the hour, and their wages
- its booking hours, and what they charged
- the bonuses that name it in `position_id`
- its total pay: salary, hourly wages and bonus, with its `total_pay_explanation`, which also says where its salary
  goes
- the year's payroll taxes: each tax on wages on that total, and each tax by the hour on its allocated
  hours and its hours coached by the hour
- its double-booked hours: the hours another coach would need while it's on two or more blocks at
  once. At each moment it's on n blocks, it counts n − 1, so three blocks at once for 3 hours count 6.
  It uses each block's start-to-end time, without setup or put-away. A block with no times adds no
  hours.
- its double-booked dates: the dates it's warned about

### Payroll tax

The Operations Plan lists each payroll tax in `plan_payroll_taxes`, charged the way it's collected.
Each is booked as its own line, named for it, wherever the wage is:

- A tax on wages is its `wage_share` × every wage: hourly coaches, labor lines, salaries and bonuses.
- A tax by the hour, such as Washington's L&I, is its `hourly_cents` × every paid hour: each hour
  of an hourly coach or a labor line paid more than $0, and each hour a salaried position's salary is
  allocated to, where that hour's share of the salary goes. A volunteer's hours and a bonus carry none.
- A tax that sets both, or neither, is left out, with a warning.
- No tax stops at a yearly cap on each person's wages, such as Social Security's. The engine charges
  one L&I rate for every hour, as for one risk class.

A draft gets Social Security (6.2%), Medicare (1.45%), WA unemployment (0.27%) and L&I ($0.45235 an
hour). A Financial Plan frozen before each tax had its own row has one "Payroll tax", its old rate
on wages.

### MTDC

MTDC follows the federal grant rule
[2 CFR 200.1](https://www.ecfr.gov/current/title-2/section-200.1), as revised in 2024. It counts
salaries and wages, fringe benefits, materials and supplies, services, travel, and the first $50,000
of each subaward. It leaves out equipment, capital spending, rent and rentals, participant support,
scholarships and fellowships, tuition remission, patient care, and each subaward over $50,000.

- Whether a cost counts is set on its account: a cost on an account with `included_in_mtdc` cleared is left out,
  whatever line it's on. Clear it for an account the rule leaves out, such as rent, equipment, scholarships and
  taxes. Equipment means an item that costs $10,000 or more and lasts more than a year; anything cheaper is a
  supply, and counts.
- Boat charters, the `resources` cost type, are left out by their cost type, whatever their account says. That's a
  stopgap until the treasurer gives them an account of their own: prod books charters, travel and the program buffer
  to one account, and travel counts.
- Every other direct cost counts, including COGS and payroll tax.
- A bonus and its payroll tax count, as incentive pay
  ([2 CFR 200.430(f)](https://www.ecfr.gov/current/title-2/section-200.430)). See [Bonuses](#bonuses).
- Indirect costs never count.

### Indirect costs

The indirect costs are allocated to the program offerings by their share of MTDC (2 CFR 200 Appendix IV), for the
books, tax and reporting. A product that isn't a program, such as charters, merchandise or storage, takes none, and
shows its own margin ([cyc-seattle/platform#242](https://github.com/cyc-seattle/platform/issues/242)). A director's
bonus never takes them: see [Bonuses](#bonuses).

- The indirect costs are everything in every indirect cost pool.
- An offering's indirect costs are `indirect_costs * offering_mtdc / total_program_mtdc`, with
  `total_program_mtdc` the MTDC of every program offering (see [MTDC](#mtdc)), and an offering's MTDC below zero
  counted as zero. The year's indirect cost rate is `indirect_costs / total_program_mtdc`.
- Each offering's share is rounded to the cent, with the rounding difference on the last offering whose share isn't
  exact. It's split over
  the pools' lines by their size, keeping each line's account and function, keyed
  `pool:<pool id>:<the original line key>`. Each line but the last is split over the offerings, so it adds up; the last
  takes what's left of each offering's share, so each offering's lines add up to its share. Each is named for the
  pooled line, and its `pool_id` names its pool, so a product's P&L shows its indirect costs by pool and account.
- With no program MTDC, the indirect costs stay on the organization, keyed `unallocated:<pool id>:<the original line
key>`, and the engine warns (`no_program_mtdc`).
- Results calculated before [cyc-seattle/platform#498](https://github.com/cyc-seattle/platform/issues/498) charged
  each product a rate set in the Operations Plan's `plan_indirect_cost_rates` × its offerings' MTDC, and kept what
  the rates didn't recover on the organization, keyed `unrecovered:<pool id>:<the original line key>`. Before
  [cyc-seattle/platform#478](https://github.com/cyc-seattle/platform/issues/478), the rates charged only programs,
  from `plan_programs`, and named an offering's share "<pool> share: <line>".
- Results calculated before the rates spread the pools by MTDC, after non-program's net offset them;
  their `offset:` lines are the part non-program's net covered. For a while the rates were on fees
  ([cyc-seattle/platform#304](https://github.com/cyc-seattle/platform/pull/304)): results calculated
  then charged each rate on the offering's price × enrollment.

### Terms

- A term is a part of the plan's year, such as Spring, or the whole year, the year term, which has no name. Its year
  is the Financial Plan's, so people read it as "2026 Spring" or "2026". A winter from December into the next year
  is in the year it starts.
- An offering's term is the `plan_terms` row its `term_id` names, which every plan offering has. One the plan
  doesn't have counts as no term, with a warning (`unknown_term`).
- A term's dates don't limit which offerings it holds, but the engine warns about an offering whose planned session
  starts outside them (`outside_term`). The year term never warns.
- Each program area has a P&L, at level `program_area_term`, for each term it has an offering in,
  in the order the terms start, the year term before another that starts the same day, and one more, with `term_id`
  null, for its offerings in no term.
  Together they add up to the area's P&L.
- A term's P&L adds up its offerings'. Costs on a product or the area, and indirect costs, already reach
  the offerings, so a term has its share of them.
- A cost left on a product or the area, because it had no offerings that year, is in no term.

### Bonuses

A bonus is set for each bonus owner and program, in the Operations Plan's `plan_bonus_owner_products`, with a
`bonus_rate` and a `shared_cost_rate` ([cyc-seattle/platform#498](https://github.com/cyc-seattle/platform/issues/498)).
Each program's bonus base takes its shared cost rate on its bonus direct costs in place of its indirect costs, which
move with every other program's MTDC, so no other program's year changes a director's bonus.

- A bonus is paid per term. For each program, in each term it has an offering in:

  ```text
  bonus_base = revenue - bonus_direct_costs - shared_cost_rate * bonus_direct_costs
  ```

  and the owner's bonus in the term is:

  ```text
  bonus = max(0, sum over the owner's programs in the term of bonus_rate * bonus_base)
  ```

  So one program's loss offsets another's gain in the same term, but a term's loss doesn't lower another term's bonus.

- `bonus_direct_costs` is its direct costs, rent and storage included, but scholarships
  ([cyc-seattle/platform#479](https://github.com/cyc-seattle/platform/issues/479)): a line on an account linked to Form
  990 Part IX line 2, grants and other assistance to domestic individuals. The program's own net still shows them.
- `bonus_direct_costs` never counts the salary of the position the bonus pays (its `position_id`), or the payroll
  taxes on it, so a bonus never pays for its own salary. Shared costs were the rate × the program's MTDC until
  [cyc-seattle/platform#554](https://github.com/cyc-seattle/platform/issues/554).
- Every base is calculated before any bonus is booked, so no bonus counts in a base, its own or another's.
- A bonus and its tax on wages count in MTDC, so they take their share of the indirect costs when the pools are
  allocated. They never feed back into a base.
- Its programs' offerings in no term make one more base, for the year, with anything booked on
  the products themselves.
- A bonus owner with a `term_id` is paid only in that term, on its offerings there. A term the
  Operations Plan doesn't have pays nothing, with a warning (`unknown_bonus_term`).
- An owner that names a program twice counts the first, and the engine warns (`bonus_program_twice`).
- Each term's bonus is charged to the programs whose bonus base is above zero, by their bases, as SailOps charges it.
  A program that lowered the bonus carries none of it:

  ```text
  program_share = bonus * bonus_base / sum of the term's bonus bases above zero
  ```

  Each program's share is rounded to the cent, with the rounding on the last that isn't exact. Within a program, its
  offerings carry its share by revenue, rounded the same way. If none has revenue, they share it evenly, and the
  engine warns (`bonus_without_revenue`). If no program above zero has an offering in the term, the term's offerings
  carry the bonus by revenue. If the term has no offerings, it's left out, with a warning (`bonus_without_offerings`).

- `bonuses` has a row for each owner and term: its programs' bonus bases added up (`net_cents`), which can be below
  zero, the bonus, `bonus_rate` when every program in it has the same one, else null, and its `bonus_explanation`.
  Its `program_area_id` is the area of all the owner's products, or null when they're in more than
  one.
- Each tax on wages × the bonus is booked on the same offerings. A bonus pays for no hours, so no tax
  by the hour is charged on it.
- A bonus owner in a program area's plan counts only that area's products. The engine warns about
  any other, and leaves it out.

#### What a bonus base counts

So a report can show a bonus base line by line beside the net
([cyc-seattle/platform#552](https://github.com/cyc-seattle/platform/issues/552)):

- `bonus_programs` has a row for each program in each bonus (`bonus_index`, into `bonuses`): its revenue and direct
  costs as its base counts them, its shared cost rate and shared costs, its bonus base, and its part of the bonus,
  each with its
  explanation (`shared_explanation`, `bonus_explanation`).
- `bonus_lines` has a row for each line on a bonus's offerings (`line_index`, into `lines`): what its base counts of
  it (`counted_cents`), how, when that's neither all of it nor none, and why the rest is left out. Scholarships, the
  owner's own salary, the bonus and its taxes count for nothing, and a payroll tax line counts all but its tax on the
  owner's salary.
- An indirect cost line counts for none of itself: in its place, its part of the shared costs. A program's shared
  costs are split over its offerings by their bonus direct costs, and an offering's over its indirect cost lines by their
  share of its indirect costs, rounding each split the same way. An offering with no indirect cost lines has its shared
  costs in a row of their own, with no line and its `offering_id`, so what a base counts always adds up to it. A tax on
  the owner's own salary with no payroll tax line to take it from is an error (`bonus_tax_without_line`).
- Results calculated before cyc-seattle/platform#498 set one `bonus_rate` for each owner, and a `basis`: after
  indirect costs, the default, charged the base each product's indirect cost rate × (its MTDC + the bonus's), so the
  bonus carried its own indirect costs; before them, it took none.

### Function

Each expense line's `function` is `program`, `management` or `fundraising`. Only an expense has one
(ASC 958-720-45), so revenue, cost of goods sold, which is netted from sales, and capital have none. Otherwise:

- a line in an indirect cost pool takes its pool's `function`, whatever its account or its own `function` says:
  budget and labor lines, and salary remainders, alike. Program admin's is `program`, though its salary is on
  accounts management salary uses too (cyc-seattle/platform#478).
- a line's own `function` wins
- a cost charged to an offering, a product or a program area is `program`, whatever its account's
  `default_function`, so coach wages and their payroll tax on an offering count in its program costs
- any other cost, on the organization, takes its account's `default_function`, or `management` without one
- indirect costs keep the function of the pooled line they're split over, so a share of Management and general stays `management`, and a share of program admin `program`

A frozen Financial Plan keeps the functions it was calculated with. Its pools have a `function` too, `program` for one
named Program admin and `management` for the rest, but its results keep what they stored.

### Line names

Each line's `line_name` says what it is:

- revenue is "Revenue", COGS "Cost of goods sold", and a revenue charge its own name
- coaches' wages are "Coach wages", the organization's boats "Boats: <boat class>", and another provider's
  "Boats from <provider>: <boat class>", such as "Boats from Charter: J/22". Results worked out before
  cyc-seattle/platform#532 call a charter "Boat charters: <boat class>".
- an activity's cost, a budget line or a labor line has its own name, as a trip did before costs were on
  activities
- a salaried position's hours are "<position>: coaching" or "<position>: management", and the rest
  of its salary "<position>: rest of salary"
- each payroll tax is its own name, such as "Social Security" or "L&I"
- a bonus is "Bonus: <role>", and each tax on it "<tax> on bonus: <role>"
- an offering's indirect costs, and any left on the organization, are named for the pooled line, such as "Medicare", with the pool in `pool_id`. Nothing reads data from a name.

### Explanations

Each figure says how it's calculated ([cyc-seattle/platform#475](https://github.com/cyc-seattle/platform/issues/475)):
each line's `explanation`, a P&L's `revenue_explanation`, `expense_explanation` and, for an offering with a capacity,
`breakeven_explanation`, a bonus's `bonus_explanation`, and a position's `total_pay_explanation`. Each is the result
first, one step a line, in the [glossary's](glossary.md) words:

```text
$17,977.88 = $10,480.50 direct costs + $7,497.38 indirect costs
$7,497.38 = $117,000.63 indirect costs × $6,480.50 MTDC ÷ $101,131.62 programs' MTDC
$6,480.50 MTDC = $10,480.50 direct costs − $4,000.00 excluded direct costs
```

- Money shows cents. An uneven rate is written as amounts, such as "$56,000.00 salary less management and general × 84 hours ÷ 1,664 hours on programs",
  not as a rounded hourly rate.
- Every amount is rounded to the cent when it's recorded, half away from zero, and each later step reads the rounded
  amount, so every step adds up exactly as written. A line is rounded once, after its parts are added up, so an
  offering's coach wages are its staff hours at each level × the level's rate.
- A split, such as the indirect costs among offerings or a bonus among offerings, rounds each share, and puts the
  rounding difference on the last share that isn't a whole number of cents already, or else the last: "+ $0.01
  rounding". So an exact share, such as 20% of $70,000.00, carries none.
- An activity cost names itself and its date: "$900.00 = Lodging on October 16".
- An activity its activity block's offerings share is costed with the rest of what they share, then split by target
  enrollment: "$4,992.00 = $6,552.00 shared activities × 16 target enrollment ÷ 21 target enrollment".
- A program cost or program area cost is split among its offerings by their own MTDC, their MTDC before program and
  area costs are spread. Each share's `explanation` is its own step, then the whole cost's, so a statement that adds
  the shares back up can show the cost once
  ([cyc-seattle/platform#552](https://github.com/cyc-seattle/platform/issues/552)): "$780.00 = $1,560.00 Camp head
  instructor prep × $3,869.20 own MTDC ÷ $7,738.40 Summer Camp own MTDC", then "$1,560.00 = 60 hours × $26.00 Senior
  Instructor".
- An indirect cost line names its offering's MTDC share, which the offering's `expense_explanation` states once:
  "$3,383.02 = $24,000.00 Insurance × MTDC share". A product's, area's or term's `expense_explanation` states its
  programs' share the same way, with the rounding its offerings' shares add.
- A bonus line: its offering's share, then the bonus: "$1,350.00 = $1,800.00 bonus × $15,000.00 Youth Racing
  bonus base in Fall ÷ $20,000.00 bonus bases above zero", then "$1,800.00 = 10% × $18,000.00 bonus base in Fall".
- A bonus: each program's part, its bonus rate × its bonus base, then the base and its shared costs:
  "$922.61 = 5% × $18,452.11 Youth Racing bonus base", "$18,452.11 Youth Racing bonus base = $58,500.00 revenue −
  $32,158.31 direct costs − $7,889.58 shared costs", "$7,889.58 Youth Racing shared costs = 25% shared cost rate ×
  $31,558.31 MTDC". With more than one program at one bonus rate, it's the rate × the bases' sum, rounded once, then
  the sum; at more than one rate, the parts' sum comes first.
- Break even gives the fees at it, and at one fewer: "29 enrollment: $12,180.00 in fees covers $12,132.13 in costs",
  then "28 enrollment: $11,760.00 in fees is $356.38 short of $12,116.38". With none, it gives the fees at its capacity.
- `src/planning/explain.ts` writes and checks the steps. Every unit test's plan checks that its steps add up.

Results calculated before cyc-seattle/platform#475 rounded each line once, at the end, so they may differ by a cent,
and their explanations are in an older style, such as "40000¢ × 12 enrolled".

### Values

Each result stores the values its amount is calculated from, so an app writes the words and never parses them
([cyc-seattle/platform#554](https://github.com/cyc-seattle/platform/issues/554)). `src/planning/values.ts` makes them.

- `calculated_as` is one of four:
  - `entered`: a budget line, a capital purchase, an activity cost entered for a date, or a salary.
  - `quantity_at_rate`: `quantity` `quantity_unit` at `unit_rate_cents` each, such as 140 hours at $20.00.
  - `percent_of_amount`: `percent_rate` of `percent_of_cents` `percent_of`, such as 6.2% of $4,926.16 wages.
  - `share`: `share_percent` of a whole, by `share_basis` out of the whole's total.
- A line made of parts with quantities in one unit, such as an offering's coach wages from its own activities and a
  shared one, adds up their quantities. It keeps `unit_rate_cents` only when every part has the same rate, so a
  blend reads as an average. Parts that are all entered stay entered.
- A share holds its share of the whole's quantity, so shares add up to quantities as well as amounts. A salary share
  holds its hours.
- A share's whole is one of:
  - A shared cost, which says what its shares are by (`split_by`) and their total (`split_total`): a shared
    activity's line by target enrollment, a program or area cost by own MTDC, a pool line by MTDC, a provider's boats
    on a day by how many each activity uses, and, in a bonus base, an offering's shared costs by its indirect costs,
    and a program's shared costs by its offerings' bonus direct costs when they don't add up to its own.
  - A position's salary, by hours out of its coaching and booking hours.
  - A program in a bonus. A line's share is of its part of the bonus, by revenue out of its revenue; a part split
    another way is a shared cost. A bonus base's share is of its shared costs, by bonus direct costs out of its
    `direct_cents`.
- `rounding_cents` is how far the amount is from its values' product, rounded to the cent: the rounding a split puts on
  one share, or a line whose parts were each rounded. A split puts it on its last share whose own amount isn't a whole
  number of cents, so an exact share, such as 20% of $70,000.00, has none.
- A line's `line_kind` is its kind, the same on every offering, which lines summed across offerings are grouped by.
- A P&L's `indirect_share_percent` is its programs' MTDC out of every program's. Break even keeps the revenue and
  costs at it, or at capacity with none, and at one fewer.
- A bonus program keeps its `share_percent` of the bonus. A
  bonus base's row says why it leaves part of a line out (`left_out_reason`).
- Every unit test's plan checks that each share's whole and total are its whole's, and that its values give its
  amount within a few cents of rounding.

### The organization's totals

`organization` adds up every line, with no dimension in its totals' names
([glossary](glossary.md#statements-and-net-assets)):

- **Revenue** is every line on a revenue account, less cost of goods sold, which is netted from sales.
- **Expenses** are every other line on an expense account.
- **Change in net assets** is revenue less expenses.
- **Capital purchases** are every line on an asset account, such as buying a powerboat.
- **Net change in cash** is the change in net assets less capital purchases. It assumes cash moves in the year it's
  earned or spent, with no loans or depreciation (ASC 230).

Breakdowns, such as revenue by source or expenses by function, come from the lines, grouped by account and
`function`. `revenueSource` gives an account's source from its Form 990 line's top line, the line a lettered line is
part of, compared exactly: Part VIII line 1 is contributions and grants, line 2 program service revenue, and every
other Part VIII line other revenue. Nothing matches a prefix or splits a line number. Cost of goods sold, line 10b, is
netted from sales.

Its `indirect` gives the indirect costs (`indirect_cents`), what the program offerings take (`allocated_cents`), what
stays on the organization (`unallocated_cents`), which is zero unless no program has MTDC, every program offering's
MTDC (`program_mtdc_cents`), and the year's `indirect_cost_rate`: `indirect_cents / program_mtdc_cents`
(2 CFR 200 Appendix IV), null with none. A Financial Plan's `plan_results` stores `indirect_cents`,
`program_mtdc_cents` and `indirect_cost_rate`, so an app reads the rate rather than working it out. Results
calculated before they were stored have them empty.
