# Calendar: schema

`schemas/calendar.yaml` holds the calendars other organizations keep, such as regional regattas,
Seattle Public Schools' days off, and federal holidays, and their events
([cyc-seattle/platform#124](https://github.com/cyc-seattle/platform/issues/124)). It's in the Data
Studio's Calendar folder. A Calendar Writer changes it, and a Calendar Reader reads it
([access.md](access.md)). `features/calendar.feature` gives the rules.

Our own sessions aren't events here. They're the catalog's `activities`, one row per day an offering
meets, and an archived activity is a cancelled one. The website's calendar and Sail Team show both.

```mermaid
erDiagram
    organizations |o--o{ calendars : keeps
    calendars ||--o{ events : holds
    calendars ||--o{ calendar_program_groups : "followed by"
    program_groups ||--o{ calendar_program_groups : follows
    venues |o--o{ events : "is sailed at"
    events ||--o{ event_boat_classes : "is for"
    boat_classes ||--o{ event_boat_classes : ""

    calendars {
        uuid id PK
        string name
        string color "#rrggbb"
        uuid organization_id FK "empty for public holidays"
        string feed_url "iCal feed, https://"
        boolean on_website
        timestamp archived_at "set: no longer kept"
    }
    events {
        uuid id PK
        uuid calendar_id FK
        string name
        date starts_on
        date ends_on "empty: one day"
        time start_time "both empty: all day"
        time end_time
        uuid venue_id FK
        string event_url
        string registration_url
        string notice_of_race_url
        string note
        timestamp archived_at "set: cancelled"
        string feed_uid "the feed's ID for it"
    }
```

## Calendars

- A calendar with an iCal feed URL gets its events from the feed each night. One with none is kept
  by hand. Holidays and school days off are calendars like any other.
- A calendar marked on the website shows its events on the website's calendar.
- The program groups that follow a calendar see its events: on the group's filter on the website's
  calendar, and on their teams' Sail Team calendars. An event has no program of its own.
- A calendar with events can't be deleted. Archive it instead, and Sail Team and the website stop
  showing it.

## Events

- An event is one row, from `starts_on` to `ends_on`, which is empty for a one-day event. With
  neither time, it's all day.
- A cancelled event is archived (`archived_at`), and stays on the calendar marked as cancelled.
- An event from a feed has a `feed_uid`, the feed's own ID for it. The sync matches the event to its
  feed's copy by calendar and `feed_uid`, and keeps that pair unique, since Directus can't make a pair
  of columns unique. The feed sets the event's calendar, name, dates and times, so the Data Studio
  shows those read-only. Its venue, links, boat classes and note are staff's to add, and the sync
  leaves them alone.
- Deleting an event drops its boat classes with it. A venue an event is sailed at can't be deleted.
