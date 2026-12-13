---
name: allocate-plan
description: Fill in a Financial Plan's activities with their staff and boats, powerboats included, and group them into blocks, in a new draft, following the program settings and the planner's notes, then fix what the engine warns about. Use when a planner asks to allocate, staff, or re-allocate a plan or part of one, such as "allocate the 2027 plan" or "re-allocate Summer weeks 3 to 5".
---

# Allocate a Financial Plan

A planner's Financial Plan holds offerings and their activities. The engine prices only what each
activity is given. A block is the activities on one date whose offerings share the costs of the ones
with no offering, such as Summer Camp on July 13: its setup, its clean up, and the powerboats every
camp uses. You decide the blocks, the shared activities, and what each activity gets, from the
program settings and the planner's notes. The engine then warns where they break a limit, and you
fix what you can.

`docs/planning-schema.md` describes every collection named here, and `docs/planning-engine.md`
says how the engine costs activities and what each warning means. Read both first.

You work as the planner, with their Plan Writer policy, which changes Program Plans in a draft but not
the Operations Plan, through the Directus MCP tools
(`mcp__directus__*`). If the tools need auth, run their `authenticate` tool first. Never use an
admin account or SQL.

## 1. Start a draft of your own

Ask the planner which Financial Plan to start from, and whether to allocate all of it or part of it,
such as one program area or some weeks.

1. Create a `financial_plans` row for the same `organization_id` and `fiscal_year`, with `parent_id` set
   to that Financial Plan, `status` `draft`, and a name that says it's yours, such as
   "2027 allocations, Nov 9". The planner's own Financial Plan stays as it is.
2. The hook copies the parent's plans into it a moment later. Read the `plans` whose
   `financial_plan_id` is the draft's until they're there, and note each one's `id`, `kind` and
   `program_area_id`. Every row you read or write from here on is in one of those plans.

## 2. Read the plan

From the Operations Plan:

- `plan_staff_levels`: each level's `staff_level_id` and hourly rate, $0 for a volunteer. The
  levels' names are in the catalog's `staff_levels`, such as Senior Instructor.
- `plan_salaried_positions`: each position's `id`, name and `hourly_coaching_rate_cents`.
- `plan_boat_providers`: who supplies boats, each with its `id` and whether its boats are the
  organization's own (`owned_by_organization`), such as a charter company, participants or a regatta host.
  `plan_boat_provider_rates` says what a provider's boat of a class costs a day; a class with none is free.
- `plan_rates`: the year's standard prices, such as Lodging, a night, each with its `id`, `amount_cents`, `unit` and account.
- Each boat class's `max_capacity` from `boat_classes`. A class that takes 0 is a powerboat, whatever
  its name.

From the catalog's asset list, how many boats of each class, sail or power, the organization has on
each day: the `boats` of that class whose asset counts from its `acquired_on`, or from the start when
it's empty, until its `disposed_on`.

- `plan_closed_dates`.
- The plan's own `notes` (`plans.notes`): the planner's notes for the whole organization.

From each Program Plan:

- `plan_programs`: each program's `staff_level_id`, `sailors_per_coach`, `sailboats_per_powerboat` and `note`.
- The plan's own `notes`: the planner's notes for the program area.
- `plan_offerings` with their capacity (`capacity`, or the target enrollment when it's empty)
  and their target enrollment (`target_enrollment`), and each one's product and planned session
  (`product_id.name`, `plan_session_id.name`); one with neither yet has them through its catalog
  offering (`offering_id.product_id`, `offering_id.session_id.name`),
  `plan_activities` with their dates and times, and any blocks already there:
  `plan_activity_blocks`, `plan_activity_staff`, `plan_activity_boats`, `plan_activity_costs`.

Then read the draft's warnings: `plan_result_warnings` filtered on the draft's `financial_plan_id`.

Read the notes, and each program's note, as what the planner wants. An older program note may be
several joined with "; ". A note is the planner's own words, so when one is
unclear, or two disagree, ask the planner rather than guess.

## 3. Write the allocations

Allocate for the participants each offering expects (`target_enrollment`), not its most: the P&L
costs every coach and boat an activity is given, so it holds what CSC expects to pay for. The engine
checks for you: it warns (`short_of_boats`) when the organization doesn't own enough boats of a class
for every offering to fill, and shows an error (`short_of_staff`) when the activities under way have
fewer staff than their programs' `sailors_per_coach` need for the participants expected, and
(`short_of_powerboats`) when the activities on the water at once have too few powerboats for their
sailboats.

For each date, in the part of the plan you're allocating:

1. **Group the activities into blocks**: a date's programs that set up and clean up together go in
   one block, with one shared setup and one shared clean up. Two teams that practise back to back, or
   side by side, still share their block's setup and clean up. A block's activities are all in one
   Program Plan.
2. **Add the shared activities** a block needs, each with no `offering_id`, its `block_id`, and its
   own times: a `setup` and a `clean_up` around the block's activities, and, only when they need it,
   an activity over the time on the water that holds the coach and powerboats they share. Share them
   only when it's needed, such as two teams one coach watches at once, or camps that together need
   more powerboats than each would have alone, or when the notes say so, such as "all the camps share
   the powerboats". When each program can have its own coach and powerboat, give them to each
   offering's own activities, and add no shared activity on the water. Setup and clean up use no boats
   (`uses_boats` false), unless the notes say a boat goes out then. Travel is the offering's own
   `travel` activity, in its block. Work on days with no offering, such as camp setup the week before
   Summer camps start, goes in a block of its own with no offerings, which names the program area that
   pays for it in `program_area_id`: the engine divides its costs among the area's offerings. Leave
   `program_area_id` empty on a block with offerings, since they pay for it.
3. **Give each activity its staff**, in `plan_activity_staff`. Start from each program's
   `sailors_per_coach`: an offering's activity needs its participants ÷ its sailors per coach staff,
   rounded up, at the program's own staff level, since a plan doesn't count on a higher level
   covering a lower one. Staff who set up or clean up go on the setup or clean up as well. A salaried
   position counts as one coach for any program. Then apply the notes, such as "if there are more
   than 12 Guppies, add a Junior Instructor". A row is either a `staff_level_id` with a `count`, or
   one salaried position's `position_id` with `count` 1 and `pay` `salary` or `hourly`. A note says
   who coaches what; a salaried position can't be on two activities at once. Staff are paid for, and
   counted over, the activity's whole time.
4. **Give powerboats**, in `plan_activity_boats`, of any class that takes 0, the classes the notes
   name or the ones the organization has that day: the engine treats every powerboat alike. Give them
   to an offering's own activity, or to the shared one its block's offerings split by participants.
   Each program's `sailboats_per_powerboat` says how many of its sailboats one powerboat can watch,
   and the engine counts every activity on the water at the same time together, so one can rely on
   another's coach boats, as Guppies do when their coaches sail with them. Give the activities out at
   once Σ (their sailboats ÷ their program's number) powerboats between them, rounded up, then apply
   the notes. A program with no number needs none.
5. **Give boats**, in `plan_activity_boats` on each offering's own activity, or on the block's shared
   one when the notes say the offerings share a fleet: a row for each class and `provider_id`, with
   its `count`. The organization's own boats come from its provider that's `owned_by_organization`;
   boats participants bring, such as "about a third bring their own Optis", a charter company's, or a
   regatta host's come from that provider. When the notes give an order of classes, such as
   "FJs first, then 420s for the rest", give the first class up to what the organization has that day
   before the next. Use another provider only when the notes say so, or the organization has too few
   that day. If the Operations Plan has no provider you need, say so in the summary instead of adding one.
   Enough seats means Σ (boats × the class's `max_capacity`) is at least the participants expected.
   An activity that doesn't use boats needs none. Set `on_water_start_time` and `on_water_end_time` on
   every activity whose boats sail, within its own times: its start and end when they're on the water
   the whole time. When it's on the water for only part of its time, such as "on the water for 2 hours
   of the practice", and the notes give only a length, put it in the middle, the time off the water
   split evenly after the start and before the end. Leave both empty only when its boats stay out of
   the water, such as at anchor through an overnight: they cost no fuel or upkeep then, but no other
   activity can use them. Set both or neither. Every boat on an activity is on the water for the same
   time. The engine counts boats out at once and charter days for the activity's whole time, and fuel,
   upkeep and the powerboats sailboats need only while they're on the water.
6. **Add costs the notes ask for**, in `plan_activity_costs` on the activity they belong to, each
   with a `name`. When one of the Operations Plan's `plan_rates` fits, such as "Lodging, a night", set
   its `rate_id` and the `quantity` you work out, such as 6 for 3 nights for 2 staff. Otherwise set an
   `account_id` and the whole `amount_cents`, such as "Food" at $50 for each of the 7 participants and
   2 staff on an overnight, $450. Airfare, lodging and miles go on the trip's `travel` activity. The
   engine doesn't recount them when enrollment or staff change, so say in the summary what each one
   assumed.

Each row you write needs a new `id`, and its plan's `id` as `plan_id`. `position_id` takes the `id` of
a position in the same Financial Plan's Operations Plan. `staff_level_id` takes a catalog `staff_levels` row's `id`, one the Operations Plan has a
rate for.

To rewrite an activity's allocation, delete its `plan_activity_staff`, `plan_activity_boats` and `plan_activity_costs` rows.
Before you delete a shared activity, delete its rows; before you delete a block, delete its shared
activities and clear the others' `block_id`: the database refuses to delete a row another one still
points at. When you re-allocate part of a plan, rewrite only that part.

## 4. Fix the warnings

Wait about a second after your last write, then read `plan_results.calculated_at` for the draft. Once
it's after your last write, read `plan_result_warnings` again. The hook works out a draft again a
moment after each change, so a burst of writes costs one run.

Fix each `allocation` warning you can within the notes: give an activity staff, swap a boat class a
note allows ("the Harpoon can take up to 10 instead of Sailqubes"), or move powerboats between
activities out at once. Stop when only warnings you can't fix are left, such as a
date whose full programs need more Sailqubes than the organization has: that one is the planner's
to decide, by chartering, buying boats, or lowering an offering's most sailors.
Leave `data` warnings for the planner, apart from saying what they are.

Don't change offerings, prices, activities' dates or times, or anything in the Operations Plan,
unless the planner asked you to.

## 5. Report

Set the draft's note (`financial_plans.note`) to one short line, at most about 120 characters, that
says what you did, such as "Allocated Summer weeks 3 to 5. 2 warnings left". It's a comment people
read beside the plan's name in sail-team, not a report, so write it with the `ui-copy` skill from
[`cyc-seattle/agent-skills`](https://github.com/cyc-seattle/agent-skills). Never put the report in it.

Give the planner the report in the conversation: what you changed, and which warnings are left and
why. If they want it in a file too, write it where they say. Don't write which note made which row
anywhere else. Then tell the planner the draft's name, and that they can:

- read its warnings and its program area pages in sail-team, and compare it with the plan it started
  from;
- keep it, and ask a Plan Admin to save it, or make it active from a date, if it's the one
  to run;
- delete it, or tell you what to change.

Deleting is the planner's, and saving and making active a Plan Admin's. Don't do them
yourself.

## Check it

Every figure in a draft you try this skill on outside the planner's own plan is made up. Never copy a
plan's real figures into the repo, an issue, or a PR.
