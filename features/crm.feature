@licensed
Feature: The CRM
  The CRM is the club's list of people: sailors, their parents, and the coaches, volunteers, and
  staff who run programs. A person's details are their name, email, and phone, any extra emails and
  phone numbers they've given the club, and who their parents and emergency contacts are. Crew
  says who does what in each program, such as coaching, Parent Coordinator, or race committee
  (crew.feature). A registration is a sailor's sign-up for a program, with their
  answers to the sign-up questions and their payments. The CRM also has each sailor's medical
  information: allergies, medications, and what to do in an emergency. That's the most private
  information the club has, so staff need a separate permission to see it.

  Staff get their permissions from the groups they're in. Each group gives its members one or more
  policies, and each policy is a named set of permissions. To change something means to add, edit,
  or delete it.

  - CRM Reader: can see people and their details, but can't change them.
  - CRM Writer: can change people and their details.

  A child's date of birth, address, email, and phone, and who their emergency contacts are, are
  private. The CRM policies show them only for an adult. Here an adult is someone 18 or over, or
  someone with no date of birth on file who is a sailor's parent or is on Crew. No CRM policy shows
  sailors' answers to the sign-up questions, which can hold anything, or a registration's discount,
  which is financial aid. A parent sees their child's details, and so does someone in their
  household, so a CRM Writer doesn't list who's a sailor's parent or who's in a household: the
  Clubspot sync and admins do. Signing in for the first time links a login to the person with its
  email, so only admins and the syncs change an email.
  - Medical Reader: can see sailors' medical information, but can't change it.
  - Medical Writer: can change sailors' medical information.

  What else someone sees depends on their role (see "Roles and groups"):

  - Community: families who have signed up for any program. They see only their own family.
  - Team: families on a team. They also see everyone on every team by name, and the email and phone
    of the adults on a team whose household chose to share them.
  - Crew: people an admin has vetted, such as staff, coaches, directors, and officers. They see
    every roster, everyone's email and phone, everyone's parents and emergency contacts, and every
    sailor's medical information.

  A team is a race team, such as Opti Race Team: a group of programs. A team's roster is everyone
  signed up for one of its programs. A sailor is on a team from when they sign up for it until 12 months after their
  last time on it ends, and a sailor's parents are on the team with them. "Parent" means anyone
  listed as a sailor's parent or guardian. A child is anyone under 18, or whose date of birth isn't
  on file.

  A household is a sailor, everyone listed as their parent, and those parents' other children. The
  Clubspot sync puts people in households from the parents Clubspot lists, so a family changes who's
  in theirs by changing their sign-ups in Clubspot. A household's details are each person's display
  name, school, email, and phone: the display name is the name the club's apps show. The school is the
  one they sail for, which may not be the one they attend. It's picked from the club's list of
  schools, or given in their own words when it isn't on the list.

  Each household decides whether its adults share their email and phone with the teams. Clubspot
  asks when a family signs a sailor up, and the answer counts for the sailor's whole household. An
  adult in the household can change the answer later, and the latest answer counts. A child never
  shares their own email or phone. A position in a program, such as Parent Coordinator, doesn't change
  what anyone sees.

  Rule: A sailor can have more than one parent, and more than one emergency contact

    Example: A sailor with two parents and two emergency contacts
      Given a sailor with two parents and two emergency contacts
      When an admin looks up the sailor's parents and emergency contacts
      Then they see both parents and both emergency contacts

  Rule: Each sailor has one set of medical information

    Example: A second set of medical information for the same sailor isn't allowed
      Given a sailor with medical information on file
      When an admin adds a second set of medical information for the sailor
      Then the CRM doesn't allow it

  Rule: A person can't be deleted while they're still listed as someone's parent

    Example: Deleting a sailor's parent isn't allowed
      Given a sailor with a parent
      When an admin deletes the sailor's parent
      Then the CRM doesn't allow it
      And the parent is still in the CRM

  Rule: A CRM Reader can see people and their details, but can't change them

    Example: A CRM Reader looks people up
      Given a user with the CRM Reader policy
      Then they can see people and their details
      But they can't change people and their details

  Rule: A CRM Writer can change people and their details

    Example: A CRM Writer adds, edits, and deletes people and their details
      Given a user with the CRM Writer policy
      Then they can change people and their details

  Rule: The CRM policies show an adult's date of birth, address, email, and phone, but not a child's

    Scenario Outline: A CRM policy shows an adult's details, but not a child's
      Given a user with the <policy> policy
      And an adult and a child, each with their details and a Clubspot sign-up form
      Then they see the adult's date of birth, address, email, and phone
      And they see who the adult's emergency contacts are
      But they don't see the child's date of birth, address, email, or phone
      And they don't see who the child's emergency contacts are

      Examples:
        | policy     |
        | CRM Reader |
        | CRM Writer |

    Example: A parent with no date of birth on file counts as an adult
      Given a user with the CRM Reader policy
      And a parent with no date of birth on file
      Then they see their email and phone

    Example: Someone on Crew with no date of birth on file counts as an adult
      Given a user with the CRM Reader policy
      And someone on Crew with no date of birth on file
      Then they see their email and phone

    Example: A Clubspot sign-up form with no date of birth counts as a child's
      Given a user with the CRM Reader policy
      And a Clubspot sign-up form with no date of birth
      Then they don't see the form's email, phone, address, or guardian and emergency answers

  Rule: A CRM user can't uncover a child's private details by searching, filtering, sorting, or looking through a related record

    Background:
      Given a user with the CRM Writer policy
      And an adult and a child, each with their details and a Clubspot sign-up form

    Example: Searching for a child's email doesn't find them
      When they search people for the child's email
      Then they don't find the child

    Scenario Outline: A list that would reveal a child's private details isn't allowed
      When they ask for <list>
      Then the CRM doesn't allow it

      Examples:
        | list                                |
        | people with the child's email       |
        | people sorted by email              |
        | people grouped by date of birth     |
        | people with the child's extra email |

    Example: Looking up the people an emergency contact is listed for doesn't find the child
      When they look up who the child's emergency contact is a contact for
      Then they don't find the child

    Example: Looking at the child's emergency contact doesn't show who it is
      When they look up the child's emergency contact by name through the link
      Then they don't see who the child's emergency contacts are

  Rule: A CRM Writer can change an adult's address and phone, but not a child's, and can't move a child's details to someone else

    Background:
      Given a user with the CRM Writer policy
      And an adult and a child, each with their details and a Clubspot sign-up form

    Example: A CRM Writer can't change a child's email
      When they change the child's email
      Then the CRM doesn't allow it

    Example: A CRM Writer can't change a parent's email
      Given the child's parent, with no date of birth on file
      When they change the parent's email
      Then the CRM doesn't allow it

    Example: A CRM Writer can't change a child's extra email
      When they change the child's extra email
      Then the CRM doesn't allow it

    Example: A CRM Writer can't move a child's extra email to someone else
      When they move the child's extra email to the adult
      Then the CRM doesn't allow it

    Example: A CRM Writer can't move a child's Google Group membership to someone else
      When they move the child's Google Group membership to the adult
      Then the CRM doesn't allow it

    Example: A CRM Writer can't turn a child's emergency contact into a parent
      When they change the child's emergency contact into a parent
      Then the CRM doesn't allow it

    Example: A CRM Writer can't merge a child into an adult
      When they approve merging the child into the adult
      Then the CRM doesn't allow it

    Example: A CRM Writer can't make a child an adult by merging them
      Given a sailor with no date of birth on file
      When they add someone with the sailor's name and an adult's date of birth
      And they approve the finding that it's the sailor twice
      And the Clubspot sync runs
      Then the sailor still has no date of birth on file

    Example: A CRM Writer can't make themselves a child's parent
      When they list themselves as the child's parent
      Then the CRM doesn't allow it

    Example: A CRM Writer can't make themselves a child's parent by merging with them
      Given the child's parent, with no date of birth on file
      When they give themselves the parent's name, and approve the finding that they're the parent twice
      And the Clubspot sync runs
      Then they still aren't the child's parent

    Example: A CRM Writer can't join a child's household
      When they put themselves in the child's household
      Then the CRM doesn't allow it

    Example: A CRM Writer can't change who a duplicate finding lists
      Given the Clubspot sync has found the adult twice
      When they change the finding to list the child
      Then the CRM doesn't allow it
      But they can approve the finding

  Rule: The CRM policies don't show sign-up answers or discounts

    Scenario Outline: A CRM policy doesn't show sign-up answers or discounts
      Given a user with the <policy> policy
      Then they can't see sailors' answers to the sign-up questions
      And they can't see registrations' discounts

      Examples:
        | policy     |
        | CRM Reader |
        | CRM Writer |

  Rule: A CRM Writer keeps the list of schools

    Example: A CRM Writer adds, edits, and deletes a school
      Given a user with the CRM Writer policy
      Then they can change the list of schools

  Rule: A CRM Reader or CRM Writer can't see medical information without a Medical policy

    Scenario Outline: A CRM policy alone doesn't let someone see medical information
      Given a user with the <policy> policy
      Then they can't see medical information
      And they can't see the medical answers on sailors' Clubspot sign-up forms

      Examples:
        | policy     |
        | CRM Reader |
        | CRM Writer |

  Rule: A Medical Reader can see every sailor's medical information, but can't change it

    Example: A Medical Reader looks up a sailor's allergies
      Given a user with the Medical Reader policy
      Then they can see medical information
      But they can't change medical information

  Rule: A Medical Writer can change medical information

    Example: A Medical Writer adds, edits, and deletes medical information
      Given a user with the Medical Writer policy
      Then they can change medical information


  Rule: Crew can see every roster, but can't change any of them

    Example: A Crew member looks at the rosters
      Given a user with the Crew role
      Then they can see the rosters
      But they can't change the rosters

  Rule: Crew can see everyone's email and phone, parents, and emergency contacts, whether or not they chose to share

    Example: A Crew member looks people up
      Given a user with the Crew role
      Then they can see people and their details
      But they can't change people and their details

    Example: A Crew member sees the email of a parent who hasn't answered the sharing question
      Given a user with the Crew role
      And a sailor in a program who hasn't answered the sharing question, and their parent
      When they look at the roster
      Then they see the sailor's parent's email

  Rule: Crew can see every sailor's medical information, but can't change it

    Example: A Crew member looks up a sailor's allergies
      Given a user with the Crew role
      Then they can see medical information
      But they can't change medical information

  Rule: Crew can see who is signed up for what, but not the sign-up answers or payments

    Example: A Crew member looks up a sailor's registrations
      Given a user with the Crew role
      Then they can see offerings and the registrations in them
      But they can't see a registration's payments
      And they can't see sign-up answers

  Rule: A family on no team sees only their own family

    Example: A parent sees their child, but not the others in the program
      Given a parent whose child is signed up for a program that isn't a team
      And another sailor in the program who chose to share, and their parent
      When they look at the roster
      Then they see only themselves and their child

    Example: A parent can see who their child's parents are, but not the other sailor's
      Given a parent whose child is signed up for a program that isn't a team
      And another sailor in the program who chose to share, and their parent
      When they look up who each sailor's parents are
      Then they see themselves listed as their child's parent
      But they don't see who the sailor's parent is

  Rule: A family can see their own children's medical information, and no one else's

    Example: A parent looks up their child's medical information
      Given a parent whose child is signed up for a program
      And another sailor in the program
      When they look up medical information
      Then they see their child's medical information
      But not the other sailor's

    Example: An adult sailor looks up their own medical information
      Given an adult sailor signed up for a program
      When they look up medical information
      Then they see their own medical information

  Rule: A family can't change their child's details or medical information

    Example: A parent can't change their child's details
      Given a parent whose child is signed up for a program
      Then they can't change their child's details
      And they can't change their child's medical information

  Rule: A family can't move their child to another program

    Example: A parent tries to move their child to another program
      Given a parent whose child is signed up for a program
      Then they can't move their child to another program

  Rule: A family on a team sees everyone on every team by name, whether or not they chose to share

    Background:
      Given a parent whose child is on a team

    Example: The parent sees a teammate who hasn't answered the sharing question, and the teammate's parent
      Given a teammate who hasn't answered the sharing question, and their parent
      When they look at the roster
      Then they see the teammate's name
      And they see the teammate's parent's name

    Example: The parent sees who a teammate's parent is
      Given a teammate who hasn't answered the sharing question, and their parent
      When they look up who each sailor's parents are
      Then they see who the teammate's parent is

    Example: The parent sees a sailor on another team
      Given a sailor who is only on another team
      When they look at the roster
      Then they see the sailor

    Example: The parent doesn't see a sailor in a program that isn't a team
      Given a sailor who is only in a program that isn't a team
      When they look at the roster
      Then they don't see the sailor

    Example: The parent still sees a sailor whose last time on a team ended a month ago
      Given a sailor whose last time on a team ended a month ago
      When they look at the roster
      Then they see the sailor

    Example: The parent doesn't see a sailor whose last time on a team ended over a year ago
      Given a sailor whose last time on a team ended 13 months ago
      When they look at the roster
      Then they don't see the sailor

  Rule: A household on a team sees each sailor's school, and each team's program area, Google Group, and coaches and Parent Coordinators

    Background:
      Given a parent whose child is on a team

    Example: The parent sees a teammate's school, but not the school on file for the teammate's parent
      Given a teammate with a school on file, and their parent, who has one on file too
      When they look at the roster
      Then they see the teammate's school
      And they don't see the teammate's parent's school

    Example: The parent sees which program area the team is in, and its Google Group
      Given the team has a Google Group
      When they look up the teams
      Then they see the team's program area and Google Group

    Example: The parent sees the team's Parent Coordinator by name, but not one whose term has ended
      Given the team has a Parent Coordinator, and one whose term ended
      When they look up the teams' coaches and Parent Coordinators
      Then they see the Parent Coordinator's name and position
      And they don't see the one whose term ended

    Example: The parent doesn't see a Google Group that isn't a team's
      Given a Google Group that isn't a team's
      When they look up the Google Groups
      Then they don't see that Google Group

  Rule: The Clubspot sync puts a sailor and everyone listed as their parent in one household

    Example: A sailor and their parent are in one household
      Given a sailor signed up through Clubspot, with a parent
      When the Clubspot sync runs
      Then the sailor and their parent are in the same household

  Rule: A parent can see everyone in their household, with their details

    Example: A parent sees their child's other parent's email and phone
      Given a parent whose child is signed up for a program, and the child's other parent
      When they look at their household
      Then they see the other parent's email and phone

  Rule: Anyone in a household can change each person's display name, phone, and school, but no one's email

    Example: A parent changes their child's display name, phone, and school
      Given a parent whose child is signed up for a program
      Then they can change their child's display name, phone, and school from the list

    Example: A parent gives a school that isn't on the list
      Given a parent whose child is signed up for a program
      Then they can give their child's school in their own words

    Example: A parent changes the other parent's phone
      Given a parent whose child is signed up for a program, and the child's other parent
      Then they can change the other parent's phone

    Example: A child changes their parent's display name, phone, and school
      Given a child who has signed in, and their parent
      Then they can change their parent's display name, phone, and school from the list

    Example: A parent can't change anyone's email
      Given a parent whose child is signed up for a program
      Then they can't change their own email or their child's

  Rule: A family can't change another household's details

    Example: A parent can't change a teammate's display name
      Given a parent whose child is on a team
      And an adult teammate who chose to share
      Then they can't change the teammate's display name

  Rule: A family on a team sees an adult's email and phone only if that adult's household chose to share

    Background:
      Given a parent whose child is on a team

    Example: The parent sees the email of an adult teammate who chose to share
      Given an adult teammate who chose to share
      When they look at the roster
      Then they see the teammate's email

    Example: The parent sees the email of a teammate's parent who chose to share
      Given a teammate who is a child, and their parent, who chose to share
      When they look at the roster
      Then they see the teammate's parent's email

    Example: The parent sees only the name of a teammate who hasn't answered
      Given a teammate who hasn't answered the sharing question, and their parent
      When they look at the roster
      Then they see the teammate's name
      But they don't see the teammate's or their parent's email or phone

    Example: The parent sees only the name of an adult teammate who chose not to share
      Given an adult teammate who chose not to share
      When they look at the roster
      Then they see the teammate's name
      But they don't see the teammate's email or phone

  Rule: A family on a team never sees a child's own email or phone

    Background:
      Given a parent whose child is on a team

    Example: The parent sees a child on a team by name only
      Given a teammate who is a child, with an email and phone of their own, and their parent, who chose to share
      When they look at the roster
      Then they see the teammate's name
      But they don't see the teammate's email or phone

    Example: A teammate with no date of birth on file counts as a child
      Given a teammate with no date of birth on file, and an email and phone of their own
      When they look at the roster
      Then they see the teammate's name
      But they don't see the teammate's email or phone

  Rule: A family whose last time on a team ended over a year ago sees only their own family

    Example: A parent whose child left the team 13 months ago sees none of the old teammates
      Given a parent whose child's last time on a team ended 13 months ago
      And an adult teammate who chose to share
      When they look at the roster
      Then they see only themselves and their child

  Rule: A family on a team can't see anyone's sharing answer, sign-up answers, extra emails or phone numbers, or medical information

    Background:
      Given a parent whose child is on a team
      And an adult teammate who chose to share

    Example: A parent looks up a teammate's sharing answer and sign-up answers
      When they look up the teammate's registration
      Then they can't see the teammate's sharing answer
      And they can't see the teammate's sign-up answers

    Example: A parent can't see the extra emails or phone numbers people have given
      Then they can't see anyone's extra emails or phone numbers

    Example: A parent looks up medical information
      When they look up medical information
      Then they see their child's medical information
      But not the teammate's

  Rule: A family on a team can't uncover a hidden email or phone by searching, filtering, sorting, or looking through a related record

    Background:
      Given a parent whose child is on a team
      And a teammate who hasn't answered the sharing question, and their parent

    Scenario Outline: Searching for a hidden email or phone doesn't find the teammate
      When they search people for <search>
      Then they don't find the teammate

      Examples:
        | search                                    |
        | the teammate's email                      |
        | the first letters of the teammate's email |
        | the teammate's phone                      |
        | any part of the teammate's email          |
        | the teammate's parent's email             |

    Example: Asking for everyone with a phone number doesn't find the teammate
      When they ask for everyone with a phone number on file
      Then they don't find the teammate

    Example: Sorting or grouping people by email or phone isn't allowed
      When they ask for a list that would reveal hidden emails or phone numbers
      Then the CRM doesn't allow it

    Example: Looking people up through their sign-ups and parent links doesn't show a hidden email or phone
      When they look the teammate and their parent up through their sign-ups and parent links
      Then they see the teammate and their parent by name
      But they don't see either one's email, phone, or medical information

  Rule: An adult in a household decides whether the household shares its email and phone

    Example: An adult sailor stops sharing, then shares again
      Given an adult sailor signed up for a program
      Then they can stop sharing and share again

    Example: A parent stops sharing, then shares again
      Given a parent whose child is on a team
      Then they can stop sharing and share again

    Example: A parent can't decide for another household
      Given a parent whose child is on a team
      And a teammate who hasn't answered the sharing question, and their parent
      Then they can't change whether the teammate's household shares

    Example: A sailor with no date of birth on file can't decide for their household
      Given a sailor with no date of birth on file, signed up for a program
      Then they can't change whether their household shares

  Rule: An adult can find their own record by their login, but no one else's

    Example: A parent finds their own record, to see whether their household shares
      Given a parent whose child is on a team
      When they look themselves up by their login
      Then they see only themselves, with whether their household shares

    Example: A parent can't look someone else up by their login
      Given a parent whose child is on a team
      And a teammate who hasn't answered the sharing question, and their parent, who has signed in
      When they look the teammate's parent up by their login
      Then the CRM doesn't allow it

  Rule: The latest answer to the sharing question counts, from Clubspot or from the family

    Example: A parent who stopped sharing says yes on a later sign-up
      Given a parent whose child is on a team, who stopped sharing
      When they say yes to sharing when they sign their child up again in Clubspot
      Then they share their email and phone

    Example: A parent who said yes in Clubspot stops sharing
      Given a parent whose child is on a team, who said yes to sharing in Clubspot
      When they stop sharing
      Then they don't share their email and phone

  Rule: A position on a race team doesn't change what someone sees

    Example: A Parent Coordinator without the Crew role sees only their own family
      Given a Parent Coordinator for a race team
      And a sailor in the program who hasn't answered the sharing question, and their parent
      When they look at the roster
      Then they don't see the sailor
      And they don't see the sailor's parent

  Rule: Being on race committee doesn't let a family member see the program's roster

    Example: A family member on race committee sees no one in the program
      Given a family member who is on race committee for a race team
      When they look at the roster
      Then they see no one in the program

  Rule: A family on a team can use the roster page on cycsail.team

    Example: A parent opens the roster page
      Given a parent whose child is on a team
      When they open the roster page
      Then the page loads without errors and shows the teams' rosters
