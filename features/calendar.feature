Feature: The calendar
  Besides our own sessions, families and staff plan around events other organizations run: regional
  regattas and clinics, school days off, and public holidays. Each of these is a calendar, such as
  PNW regattas or Seattle Public Schools, kept by an organization, such as a yacht club or a school
  district, or by no one we track, as public holidays are. A calendar can show on the website, and
  program groups, such as a race team, can follow it, so their families see its events. A calendar
  with an iCal feed gets its events from the feed each night. One without is kept by hand.

  An event is on one calendar, from its first day to its last, at a venue or none, and for one or more
  boat classes, such as Opti or ILCA. A cancelled event stays on its calendar, marked as cancelled.

  Race and program staff change the calendars. They have the Calendar Writer policy. The Calendar
  Reader policy lets someone see them without changing them. Both can see the organizations, venues,
  boat classes, and program groups a calendar names, but can't change them. Calendars are public:
  anyone, signed in or not, sees every calendar that isn't archived and its events, but not where an
  event came from in its feed. To change something means to add, edit, or delete it.

  Rule: A calendar doesn't need an organization

    Example: An admin adds a calendar of public holidays
      When an admin adds a calendar with no organization
      Then the calendar is kept

  Rule: Each event is on a calendar, and has a name and a first day

    Scenario Outline: An event with no <detail> isn't allowed
      When an admin adds an event with no <detail>
      Then the calendar doesn't allow it

      Examples:
        | detail    |
        | calendar  |
        | name      |
        | first day |

  Rule: A calendar, organization or venue that an event needs can't be deleted

    Scenario Outline: Deleting <thing> isn't allowed
      Given <thing>
      When an admin deletes it
      Then the calendar doesn't allow it
      And it's still there

      Examples:
        | thing                         |
        | a calendar with an event on it |
        | an organization with a calendar |
        | a venue an event is sailed at |

  Rule: A wrong event can be deleted, even when it names boat classes

    Example: Deleting an event for a boat class
      Given an event for a boat class
      When an admin deletes the event
      Then the event is gone
      But the boat class is still in the catalog

  Rule: Each night, a calendar with a feed gets its events from the feed

    Example: An event in the feed is added to the calendar
      Given a calendar with a feed that has a regatta in it
      When the calendar's feed is imported
      Then the regatta is on the calendar

    Example: A regatta the feed moves moves on the calendar, and keeps staff's note
      Given a calendar with a feed that has a regatta in it
      And the calendar's feed is imported
      And staff add a note to the regatta
      When the feed moves the regatta a day later
      And the calendar's feed is imported again
      Then the regatta is on its new day
      And it still has staff's note

    Example: A regatta that drops out of the feed is marked as cancelled
      Given a calendar with a feed that has a regatta in it
      And the calendar's feed is imported
      When the feed no longer has the regatta
      And the calendar's feed is imported again
      Then the regatta is still on the calendar, marked as cancelled

  Rule: A Calendar Reader can see the calendars, but can't change them

    Example: A Calendar Reader looks up the calendars
      Given a user with the Calendar Reader policy
      Then they can see the calendars
      But they can't change the calendars

  Rule: A Calendar Writer can change the calendars

    Example: A Calendar Writer adds, edits, and deletes calendars and their events
      Given a user with the Calendar Writer policy
      Then they can change the calendars

  Rule: The Calendar policies see what a calendar names, but can't change it

    Scenario Outline: A <policy> looks up who keeps a calendar, where its events are, and who follows it
      Given a user with the <policy> policy
      Then they can see the directory
      And they can see boat classes
      And they can see program groups' names
      But they can't change the directory
      And they can't change boat classes
      And they can't change program groups

      Examples:
        | policy          |
        | Calendar Reader |
        | Calendar Writer |

  Rule: Anyone can see the calendars that aren't archived, but only the Calendar policies change them

    Example: A family sees the calendars and their events
      Given a user with the Community role
      Then they can see the calendars
      But they can't change the calendars

    Example: Someone who isn't signed in sees a calendar and its regatta
      Given a calendar with a regatta on it
      Then someone who isn't signed in can see the calendar and its regatta

    Example: No one but staff sees an archived calendar
      Given an archived calendar with a regatta on it
      Then someone who isn't signed in can't see the calendar or its regatta

    Example: No one but staff sees where a regatta came from in its calendar's feed
      Given a regatta from a calendar's feed
      Then someone who isn't signed in can't see where it came from in the feed
