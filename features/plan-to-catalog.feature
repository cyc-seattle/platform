Feature: The plan-to-catalog sync
  A Catalog Writer brings the Financial Plan in force for a year into the catalog with a sync, a draft as well as one
  the board approved and froze, so the website can show a season while its plan is still changing. The sync
  compares the Financial Plan in force with the catalog, and shows each difference: a term, session or
  offering the catalog doesn't have yet, a term's dates, a session's name and dates, an offering's term, capacity and
  price, its schedule, and its activities. Terms come first, since every offering is in one. The Catalog Writer reviews the differences in Sail Team and applies the ones they choose. Nothing
  is kept between syncs, so a difference shows every time until the plan and the catalog agree.

  The plan holds what's planned, and the catalog what's really on sale or running. Each Program Plan has its own
  sessions, such as Week 9, so two Program Plans that both run in Week 9 each plan one.

  An offering's schedule is the days of the week it meets, worked out from the plan's activities: each weekday with
  an activity in at least half the weeks that have any, at the times most of them share.

  A block is activities on one day that share their coaches and boats, such as two teams' Tuesday practice. The sync
  puts the catalog's activities in the same blocks as the plan's. It matches a block in the plan with the catalog's
  block on the same day that has the most of its activities. A block's activities that aren't in the catalog yet
  show once the sync has added them. Every figure here is made up.

  Rule: The sync makes the plan's terms the catalog doesn't have, and puts each offering it makes in its term

    Example: A new Fall term
      Given a frozen Financial Plan whose Operations Plan has a new term, Fall, from September 1 to November 30
      And an offering in Fall, in a new session
      When the sync compares the plan with the catalog
      Then it makes the catalog term Fall, from September 1 to November 30
      And it makes the offering in that term

  Rule: The sync shows each date the plan gives a term that its catalog term doesn't have

    Example: A Fall that ends a week later
      Given a frozen Financial Plan whose Operations Plan has a term, Fall, from September 1 to November 30
      And its catalog term ends on November 22
      When the sync compares the plan with the catalog
      Then it shows the term's last day changing from November 22 to November 30

  Rule: The sync makes one catalog session for the plan's sessions that have the same name and dates

    Example: Two programs in a new week
      Given a frozen Financial Plan with an offering in a new session, Week 9, from August 16 to August 20
      And another Program Plan has an offering in its own Week 9, on the same days
      When the sync compares the plan with the catalog
      Then it makes one catalog session, Week 9, from August 16 to August 20, for both Program Plans
      And it makes a catalog offering in that session for each of the two offerings

  Rule: The sync shows each name or date the plan gives a session that its catalog session doesn't have

    Example: A week that ends a day later
      Given a frozen Financial Plan with an offering in Week 1, from June 21 to June 25
      And its catalog session ends on June 24
      When the sync compares the plan with the catalog
      Then it shows the session's last day changing from June 24 to June 25

  Rule: The sync shows each value the plan gives an offering that its catalog offering doesn't have

    Example: The board raised a price
      Given a frozen Financial Plan that plans an offering at $395 a sailor
      And its catalog offering is $350 a sailor
      When the sync compares the plan with the catalog
      Then it shows the offering's price changing from $350 to $395

  Rule: The sync adds the plan's activities to the catalog, and archives one the plan doesn't have

    Example: Two practices to add, and one to archive
      Given a frozen Financial Plan that plans an offering with practices on June 21 and June 23
      And its catalog offering has a practice on June 24
      When the sync compares the plan with the catalog
      Then it adds the practices on June 21 and June 23
      And it archives the practice on June 24

  Rule: A plan activity with no start or end time stays out of the catalog

    Example: A practice with no times yet
      Given a frozen Financial Plan that plans an offering with a practice on June 21 with no times
      When the sync compares the plan with the catalog
      Then it skips the practice on June 21

  Rule: An offering's schedule is each weekday with an activity in at least half the weeks

    Example: Tuesdays and Thursdays, and one Saturday
      Given a frozen Financial Plan that plans an offering with practices every Tuesday and Thursday for four weeks
      And a practice on one Saturday
      When the sync compares the plan with the catalog
      Then it shows the offering's schedule as Tuesdays and Thursdays

  Rule: The sync reads a draft Financial Plan in force as it reads a frozen one

    Example: A price in a draft the board hasn't approved yet
      Given a draft Financial Plan that plans an offering at $395 a sailor
      And its catalog offering is $350 a sailor
      When the sync compares the plan with the catalog
      Then it shows the offering's price changing from $350 to $395

  Rule: A catalog offering another of the year's Financial Plans plans, but the plan in force doesn't, is archived

    Example: A week the board cut
      Given a frozen Financial Plan that plans an offering at $395 a sailor
      And another of the year's Financial Plans plans another offering
      When the sync compares the plan with the catalog
      Then it archives the other offering

  Rule: The sync puts the catalog's activities in the same blocks as the plan's

    Example: A practice that shares its coaches and boats
      Given a Financial Plan that plans an offering with practices on June 21 and June 23
      And the plan has a block, Doublehanded practice, on June 23, with the practice on June 23
      And the board has approved the plan
      And its catalog offering has practices on June 21 and June 23
      When the sync compares the plan with the catalog
      Then it makes a catalog block, Doublehanded practice, on June 23, with the practice on June 23

  Rule: A catalog block that no block in the plan matches is archived

    Example: A block the plan dropped
      Given a frozen Financial Plan that plans an offering with practices on June 21 and June 23
      And its catalog offering has practices on June 21 and June 23
      And the catalog has a block on June 23 with the practice on June 23
      When the sync compares the plan with the catalog
      Then it archives the catalog block on June 23

  Rule: The sync warns when a block in the plan has an activity on another day

    Example: A block with a practice two days before it
      Given a Financial Plan that plans an offering with practices on June 21 and June 23
      And the plan has a block, Doublehanded practice, on June 23, with both practices
      And the board has approved the plan
      When the sync compares the plan with the catalog
      Then it warns that the block on June 23 has a practice on June 21
