# Crew: schema

`schemas/crew.yaml` holds Crew: everyone who works for CSC, volunteers and staff, with their
positions, terms, qualifications, and what the public website shows of them
([cyc-seattle/platform#263](https://github.com/cyc-seattle/platform/issues/263)). It's in the Data
Studio's Crew folder. `features/crew.feature` gives the rules.

```mermaid
erDiagram
    people ||--o| crew_members : "on Crew"
    crew_members ||--o{ crew_terms : serves
    crew_positions ||--o{ crew_terms : "filled by"
    race_teams |o--o{ crew_terms : "in"
    program_areas |o--o{ crew_terms : "in"
    staff_levels |o--o{ crew_terms : "paid at"
    crew_positions ||--o{ crew_position_qualifications : needs
    qualifications ||--o{ crew_position_qualifications : "needed by"
    crew_members ||--o{ crew_qualifications : holds
    qualifications ||--o{ crew_qualifications : "held as"
    crew_members ||--o{ website_crew : "on the website"
    website_crew_sections |o--o{ website_crew : "on Our Crew"
    program_groups |o--o{ website_crew : "on a group's page"

    crew_members {
        uuid id PK
        uuid person_id FK "unique, required"
        boolean show_full_name
        text website_bio
        uuid website_photo FK "in the Website folder"
    }
    website_crew {
        uuid id PK
        uuid crew_member_id FK "required"
        uuid section_id FK "an Our Crew list, or"
        uuid program_group_id FK "a group's page"
    }
    crew_positions {
        uuid id PK
        string name "such as Treasurer or Parent Coordinator"
        text description
    }
    crew_terms {
        uuid id PK
        uuid crew_member_id FK
        uuid position_id FK
        uuid race_team_id FK "where the job is, if in one"
        uuid program_area_id FK
        date starts_on "blank: no bound"
        date ends_on "blank: no bound"
        string note
        uuid staff_level_id FK "pay"
        int hourly_rate_cents "pay: their own rate"
        boolean profit_share "pay"
    }
    crew_qualifications {
        uuid id PK
        uuid crew_member_id FK
        uuid qualification_id FK
        date earned_on
        date expires_on "blank: never"
        string note
    }
```

- **A crew member** is one person, once. Deleting a person on Crew is refused, as is deleting a crew
  member with terms or qualifications.
- **A position** is a job, such as Treasurer, Head Coach, or Parent Coordinator. It's general: a
  Parent Coordinator on each of three race teams is one position and three terms. Directus calls a
  sign-in's access a role, so a job is never called one. A committee is a group, whose members an
  admin adds by hand, and a position doesn't name one. Giving access from positions is
  [cyc-seattle/platform#334](https://github.com/cyc-seattle/platform/issues/334).
- **A term** is one crew member in one position. It's current on a day when `starts_on` is blank or
  on or before it, and `ends_on` is blank or on or after it, by the calendar in Seattle:
  `isCurrentTerm` in `src/model/crew/` says so for the syncs. Ended terms stay. A term can name the
  race team or program area its job is in, and gsuite-sync puts a term's holder in its race team's
  Google Group. Deleting a race team, program area, position, or staff level a term names is refused.
- **A term's pay** is its staff level, the person's own hourly rate if not the level's, and whether
  they get a share of the profit ([cyc-seattle/platform#125](https://github.com/cyc-seattle/platform/issues/125)).
  A coach is active while their term is current. An archived staff level (`staff_levels.archived_at`
  set) stays on the terms that have it, and the picker offers only the rest.
- **A qualification held** is one of the catalog's `qualifications`, earned on a date, and usually
  expiring on one. A renewal is a new row. Someone has a qualification while they hold one in date,
  or one that covers it (`qualification_covers`). Each position lists the qualifications it needs,
  so sail-team shows who is missing one, or holds one that expires in the next 90 days.
- **The public profile** is the crew member's name in the CRM, `website_bio`, `website_photo`, and
  the website's lists they're on, in `website_crew`: each a list on Our Crew or a program group's
  page. They're on the website while they're on one. The website build reads those,
  `show_full_name`, the current terms of crew members on the website, and each position's name:
  never pay or qualifications ([website.md](website.md)).
- **The name on the website** is the person's first name, or first and last name when
  `show_full_name` is set. It's off by default. Nothing copies the name: the build reads the
  person's `first_name` and `last_name` itself, through a rule that shows only those two fields, and
  only of a person whose crew member is on the website (`people.crew_members`, a hidden list).
  A name changed in the CRM shows on the next publish, which runs nightly.

Directus can't compare one row with another, so nothing stops overlapping terms for one person in
one position. Sail-team shows both.

## Who can do what

| Policy                               | Reads                                                                                                                                            | Changes                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Crew Writer                          | Every Crew collection; people's names and adults' emails; programs, program areas, qualifications, and staff levels by name; the website's lists | Every Crew collection, who's on the website's lists, and photos in the Website folder |
| Crew Reader                          | The same, but a term's pay                                                                                                                       | Nothing                                                                               |
| CRM Reader, CRM Writer               | Crew members' people, positions, and terms, but pay                                                                                              | Nothing in Crew                                                                       |
| Plan Reader, Plan Writer, Plan Admin | Terms with their pay, crew members' people, positions' names, and people's names                                                                 | Nothing in Crew                                                                       |
| Website Build                        | Public profiles on the website, their people's first and last names, their current terms, positions' names, and the lists they're on             | Nothing                                                                               |

Groups give each of them, and an admin fills each group by hand. No role gets a Crew policy, and
the Crew role reads nothing in Crew. [access.md](access.md) has the rest.

A person merge moves a duplicate's crew member to the person kept, when it's the only one in the
group. When two of them are on Crew, nothing moves, and the merge stops on the final delete until an
admin settles it.
