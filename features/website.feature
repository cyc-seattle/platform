@licensed
Feature: The public website
  The center's public website, cyccommunitysailing.org, is built from content kept here: its pages,
  the pages of program groups and programs, questions and answers, policies, and sponsors. A program
  group, such as Summer Camps or Opti Race Team, and a program, each have a page only when it's turned on. Staff
  put each crew member on the website's lists that show them: a list on Our Crew, such as the
  doublehanded coaches, or a group's page, since a camp's instructors aren't a race team's coaches.
  A crew member is on the website while they're on one of its lists, and a list shows their public
  profile while they hold a position. A profile is their name, a bio, and a photo. The pictures the website shows are kept in a Website
  folder of their own.

  The website is built outside the club's systems, by a service account of its own: the website
  build. Anything it can see could end up on the public website. So it can see the website, its
  pictures, and the public profiles of crew on the website, with the first and last name of each.
  It can see each program's and group's page, which groups hold which, and what's on sale, so a
  program page shows its dates and prices: each program's name and ages, and each offering on sale. A program
  that stops running is archived, and the website build can't see it. An offering is on sale when it isn't archived, its program isn't either, and its session is in a
  Clubspot camp that isn't archived. A session planned before its camp exists is in none, so it isn't on
  sale yet. It sees each one's price, capacity and how many are confirmed, its session's camp, with the
  camp's name, whether it's public in Clubspot, and whether it takes registrations, and its
  Clubspot class, with when that class takes registrations, its schedule (the days and times it meets each week), and each day it meets
  that isn't cancelled. It also sees each upcoming day, not cancelled, of an offering of a program
  with a page, on sale or not, so the website's calendar shows our own sessions, and the schedule of each of its
  offerings, so the program's page shows a season planned before its camp exists, with its days and times. And it sees the
  calendars marked on the website that aren't archived, such as regional regattas, with their
  events, cancelled ones included, the program groups that follow each, and the names of the
  organizations, venues and boat classes they name. It can see nothing else. The website shows only the first name unless staff choose the full name.

  People see the website's content through the Website Reader policy, and change it through the Website Writer
  policy. A program's or program group's page is part of the catalog, so only a Catalog Writer changes it, and who's
  on a crew list is part of Crew.

  Rule: A Website Reader can see the website, and a Website Writer can change it

    Example: A Website Reader sees the website, but changes none of it
      Given a user with the Community role and the Website Reader policy
      Then they can see the website
      But they can't change the website's pages, policies and sponsors

    Example: A Website Writer adds, edits, and deletes what's on the website
      Given a user with the Community role and the Website Writer policy
      Then they can see the website
      And they can change the website's pages, policies and sponsors

    Example: A Website Writer can't change a program or program group, its page included
      Given a user with the Community role and the Website Writer policy
      Then they can't change programs
      And they can't change program groups

  Rule: The website build can see the website and its pictures

    Example: The website build can see every part of the website
      Given the website build's service account
      Then it can see the website

    Example: The website build can see a page on the website
      Given the website build's service account
      And a page on the website
      Then it can see the page

    Example: The website build can see a picture in the website's folder
      Given the website build's service account
      And a picture in the website's folder
      Then it can see the picture

  Rule: The website build sees a crew member's public profile, and nothing else about them

    Example: The website build sees a crew member on the website and their current position
      Given the website build's service account
      And a crew member on the website, with a current term as Head Coach
      Then it can see their first and last name, whether to show both, and their bio and photo
      And it can see their term as Head Coach

    Example: The website build sees only a crew member's name in the CRM
      Given the website build's service account
      And a crew member on the website, with a current term as Head Coach
      Then it can't see anything else about them in the CRM
      And it can't see their qualifications or pay

    Example: The website build can't see a crew member who isn't on the website
      Given the website build's service account
      And a crew member who isn't on the website, with a current term as Head Coach
      Then it can't see them or their terms
      And it can't see their name

    Example: The website build can't see anyone in the CRM who isn't crew on the website
      Given the website build's service account
      And a person in the CRM who isn't on Crew
      Then it can't see their name

    Example: A crew member on a program group's page is on the website
      Given the website build's service account
      And a crew member on a program group's page, with a current term as Head Coach
      Then it can see that they're on the group's page
      And it can see their first and last name, whether to show both, and their bio and photo

    Example: The website build can't see a term that has ended
      Given the website build's service account
      And a crew member on the website whose term as Treasurer ended yesterday
      Then it can't see that term

    Example: The website build can't search crew by what it can't see
      Given the website build's service account
      When it searches crew members by their person's email
      Then it isn't allowed

  Rule: The website build sees what's on sale, and nothing else about it

    Example: The website build sees an offering on sale, and how full it is
      Given the website build's service account
      And an offering in a public Clubspot camp, with a sailor confirmed in it
      Then it can see the offering's dates, price and capacity, and that one is confirmed
      And it can see the offering's camp, and whether it takes registrations
      And it can see when the offering's class takes registrations
      But it can't see who registered, or its session's link to Clubspot

    Example: The website build sees an offering's schedule and the days it meets
      Given the website build's service account
      And an offering in a public Clubspot camp, which meets on Tuesdays from 4:15 to 7:30 pm
      Then it can see the offering's schedule
      And it can see the days the offering meets

    Example: The website build can't see a day that's cancelled
      Given the website build's service account
      And an offering in a public Clubspot camp, with one of its days cancelled
      Then it can't see the cancelled day

    Example: The website build can't see an archived offering
      Given the website build's service account
      And an archived offering
      Then it can't see the offering

    Example: The website build can't see a program that stopped running, or its offerings
      Given the website build's service account
      And an offering in a public Clubspot camp, of a program that stopped running
      Then it can't see the program
      And it can't see the offering, its schedule, or the days it meets

    Example: The website build can't see an offering in no Clubspot camp
      Given the website build's service account
      And an offering in no Clubspot camp, which meets on Tuesdays from 4:15 to 7:30 pm
      Then it can't see the offering, its schedule, or the days it meets

    Example: The website build can't see an offering in an archived Clubspot camp
      Given the website build's service account
      And an offering in an archived Clubspot camp, which meets on Tuesdays from 4:15 to 7:30 pm
      Then it can't see the offering, its schedule, or the days it meets
      And it can't see the camp

    Example: The website build sees an offering in a Clubspot camp that isn't public, and that the camp isn't
      Given the website build's service account
      And an offering in a Clubspot camp that isn't public
      Then it can see the offering's dates, price and capacity, and that one is confirmed
      And it can see the offering's camp, and that it isn't public

  Rule: The website build sees the calendars on the website, and the days our programs with a page meet

    Example: The website build sees a calendar on the website and its regattas
      Given the website build's service account
      And a calendar on the website, with a regatta on it at a venue, for a boat class
      Then it can see the calendar and the regatta, with its venue and boat class
      But it can't see where the regatta came from in the calendar's feed

    Example: The website build can't see a calendar that isn't on the website
      Given the website build's service account
      And a calendar that isn't on the website, with a regatta on it
      Then it can't see the calendar or the regatta

    Example: The website build can't see an archived calendar
      Given the website build's service account
      And an archived calendar that was on the website, with a regatta on it
      Then it can't see the calendar or the regatta

    Example: The website build sees the upcoming days of a program with a page, even when it isn't on sale
      Given the website build's service account
      And an offering in no Clubspot camp, of a program with a page, which met last week and meets next week
      Then it can see the day it meets next week
      But it can't see the day it met last week

    Example: The website build sees the schedule of a program with a page, even when it isn't on sale
      Given the website build's service account
      And an offering in no Clubspot camp, of a program with a page, which meets on Tuesdays from 4:15 to 7:30 pm
      Then it can see the offering's schedule

    Example: The website build sees the schedule of a program in a race team with a page, even when it isn't on sale
      Given the website build's service account
      And an offering in no Clubspot camp, of a program in a group in a race team with a page, which meets on Tuesdays from 4:15 to 7:30 pm
      Then it can see the offering's schedule

  Rule: The website build can't see anything else

    Example: The website build can't see anything outside the website, crew's public profiles, what's on sale, and the calendars
      Given the website build's service account
      Then it can't see anything outside the website, crew's public profiles, what's on sale, and the calendars

    Scenario Outline: The website build can't see <records>
      Given the website build's service account
      Then it can't see <records>

      Examples:
        | records                  |
        | people and their details |
        | medical information      |
        | registrations            |
        | the rest of the catalog  |
        | plans                    |
        | groups                   |
        | qualifications held      |

    Example: The website build can't see a picture kept anywhere else
      Given the website build's service account
      And a picture outside the website's folder
      Then it can't see the picture

    Example: The website build sees only a program's name, ages, group and page through its group
      Given the website build's service account
      And a program with a page, in a group
      When it looks at the program through its group
      Then it sees only the program's name, ages, group and page

    Example: The website build can't find out about a picture kept elsewhere by searching
      Given the website build's service account
      And a sponsor whose logo is kept outside the website's folder
      When it searches the sponsors by their logo's file name
      Then it isn't allowed
