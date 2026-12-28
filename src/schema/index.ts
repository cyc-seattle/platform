// Generated from schemas/*.yaml by `mise run schema-types`. Don't edit it by hand.

/** Every collection, for `createDirectus<Schema>()`. */
export interface Schema {
  accounts: Accounts[];
  activities: Activities[];
  activity_blocks: ActivityBlocks[];
  announcements: Announcements[];
  assets: Assets[];
  audit_findings: AuditFindings[];
  boat_classes: BoatClasses[];
  boats: Boats[];
  calendar_program_groups: CalendarProgramGroups[];
  calendars: Calendars[];
  clubspot_camps: ClubspotCamps[];
  clubspot_classes: ClubspotClasses[];
  clubspot_custom_field_definitions: ClubspotCustomFieldDefinitions[];
  clubspot_custom_field_responses: ClubspotCustomFieldResponses[];
  clubspot_entry_caps: ClubspotEntryCaps[];
  clubspot_participants: ClubspotParticipants[];
  clubspot_promoted_fields: ClubspotPromotedFields[];
  clubspot_registration_billing: ClubspotRegistrationBilling[];
  clubspot_registration_entries: ClubspotRegistrationEntries[];
  clubspot_registrations: ClubspotRegistrations[];
  clubspot_session_classes: ClubspotSessionClasses[];
  clubspot_sessions: ClubspotSessions[];
  contact_points: ContactPoints[];
  contacts: Contacts[];
  crew_members: CrewMembers[];
  crew_position_qualifications: CrewPositionQualifications[];
  crew_positions: CrewPositions[];
  crew_qualifications: CrewQualifications[];
  crew_terms: CrewTerms[];
  event_boat_classes: EventBoatClasses[];
  events: Events[];
  financial_plans: FinancialPlans[];
  form_990_lines: Form990Lines[];
  google_group_memberships: GoogleGroupMemberships[];
  google_groups: GoogleGroups[];
  group_members: GroupMembers[];
  group_policies: GroupPolicies[];
  groups: Groups[];
  households: Households[];
  links: Links[];
  medical_profiles: MedicalProfiles[];
  offering_schedule: OfferingSchedule[];
  offerings: Offerings[];
  organization_cost_accounts: OrganizationCostAccounts[];
  organizations: Organizations[];
  people: People[];
  plan_activities: PlanActivities[];
  plan_activity_blocks: PlanActivityBlocks[];
  plan_activity_boats: PlanActivityBoats[];
  plan_activity_costs: PlanActivityCosts[];
  plan_activity_staff: PlanActivityStaff[];
  plan_boat_provider_rates: PlanBoatProviderRates[];
  plan_boat_providers: PlanBoatProviders[];
  plan_boat_rates: PlanBoatRates[];
  plan_bonus_owner_products: PlanBonusOwnerProducts[];
  plan_bonus_owners: PlanBonusOwners[];
  plan_budget_lines: PlanBudgetLines[];
  plan_capital_items: PlanCapitalItems[];
  plan_closed_dates: PlanClosedDates[];
  plan_labor_lines: PlanLaborLines[];
  plan_offerings: PlanOfferings[];
  plan_payroll_taxes: PlanPayrollTaxes[];
  plan_pools: PlanPools[];
  plan_programs: PlanPrograms[];
  plan_rates: PlanRates[];
  plan_result_bonus_lines: PlanResultBonusLines[];
  plan_result_bonus_programs: PlanResultBonusPrograms[];
  plan_result_bonuses: PlanResultBonuses[];
  plan_result_capital: PlanResultCapital[];
  plan_result_lines: PlanResultLines[];
  plan_result_pnl: PlanResultPnl[];
  plan_result_positions: PlanResultPositions[];
  plan_result_shared_costs: PlanResultSharedCosts[];
  plan_result_warnings: PlanResultWarnings[];
  plan_results: PlanResults[];
  plan_revenue_charges: PlanRevenueCharges[];
  plan_salaried_bookings: PlanSalariedBookings[];
  plan_salaried_positions: PlanSalariedPositions[];
  plan_sessions: PlanSessions[];
  plan_staff_levels: PlanStaffLevels[];
  plan_terms: PlanTerms[];
  plans: Plans[];
  products: Products[];
  program_areas: ProgramAreas[];
  program_boat_classes: ProgramBoatClasses[];
  program_groups: ProgramGroups[];
  programs: Programs[];
  qualification_covers: QualificationCovers[];
  qualifications: Qualifications[];
  race_teams: RaceTeams[];
  registrations: Registrations[];
  schools: Schools[];
  sessions: Sessions[];
  staff_levels: StaffLevels[];
  staff_roles: StaffRoles[];
  storage_areas: StorageAreas[];
  sync_leases: SyncLeases[];
  sync_runs: SyncRuns[];
  sync_tasks: SyncTasks[];
  terms: Terms[];
  venues: Venues[];
  website_addresses: WebsiteAddresses[];
  website_crew: WebsiteCrew[];
  website_crew_sections: WebsiteCrewSections[];
  website_faq_topics: WebsiteFaqTopics[];
  website_faqs: WebsiteFaqs[];
  website_page_sections: WebsitePageSections[];
  website_pages: WebsitePages[];
  website_pages_faq_topics: WebsitePagesFaqTopics[];
  website_policies: WebsitePolicies[];
  website_policy_versions: WebsitePolicyVersions[];
  website_program_faq_topics: WebsiteProgramFaqTopics[];
  website_program_gallery: WebsiteProgramGallery[];
  website_program_group_faq_topics: WebsiteProgramGroupFaqTopics[];
  website_program_group_gallery: WebsiteProgramGroupGallery[];
  website_settings: WebsiteSettings;
  website_sponsor_levels: WebsiteSponsorLevels[];
  website_sponsors: WebsiteSponsors[];
  directus_users: DirectusUsers[];
}

/** The chart of accounts that plans, results, and actuals book to. */
export interface Accounts {
  id: string;
  /** The chart-of-accounts code. */
  number: string;
  name: string;
  type: "revenue" | "expense" | "asset" | "liability" | "net_assets";
  /** The Form 990 line it's reported on, which sets its revenue's source or its expense's kind. */
  form_990_line_id: string | Form990Lines | null;
  /** The functional-expense column a line booked here takes unless it sets its own. */
  default_function: "program" | "management" | "fundraising" | null;
  parent_id: string | Accounts | null;
  /** The account this one offsets. */
  contra_account_id: string | Accounts | null;
  /** Kept for history, and closed to new lines. */
  retired: boolean;
  /** Its costs count in MTDC (modified total direct costs), which indirect costs are allocated by. Clear it for a cost 2 CFR 200.1 leaves out, such as rent, equipment, scholarships, taxes or charters. */
  included_in_mtdc: boolean;
}

/** One day an offering meets, with its times. */
export interface Activities {
  id: string;
  offering_id: string | Offerings;
  /** The day it happens. */
  date: string;
  start_time: string;
  end_time: string;
  /** Set when it's cancelled. */
  archived_at: string | null;
  /** The block it shares coaches and boats with, if any. */
  block_id: string | ActivityBlocks | null;
}

/** Activities on one day that share their coaches and boats, such as the doublehanded teams' Tuesday practice. */
export interface ActivityBlocks {
  id: string;
  /** The day it happens. */
  date: string;
  /** Such as Doublehanded Tuesday. */
  name: string | null;
  /** The activities that share its coaches and boats, all on its day. */
  activities: (string | Activities)[];
  /** Set when it's cancelled. */
  archived_at: string | null;
}

/** What Sail Team's home page shows, newest first. */
export interface Announcements {
  id: string;
  title: string;
  body: string;
  /** The date the home page shows. Newest comes first. */
  published_on: string;
}

/** Each boat, motor and piece of equipment CSC owns: sailboats, powerboats such as RIBs, motors, and others such as trailers. Planning counts the boats of each class CSC has on each day. */
export interface Assets {
  id: string;
  /** A sailboat or powerboat also needs a row in Boats. Directus can't check that, so keep them matching. */
  kind: "sailboat" | "powerboat" | "motor" | "other";
  /** Its name, if it has one, such as Scooter or the van. */
  name: string | null;
  /** This asset's boat details, if it is a sailboat or powerboat. */
  boats: (string | Boats)[];
  /** Who made it, such as Zodiac or Yamaha. */
  make: string | null;
  /** Its model. A boat's model is its boat class, in Boats. */
  model: string | null;
  /** The number that identifies it: a boat's hull number (HIN), a vehicle's VIN, or a serial number. */
  identifier: string | null;
  /** The state registration number, such as WN 1234 AB, if it has one. */
  registration_number: string | null;
  /** Its book value, as in QuickBooks account 1500. In cents: 12500 is $125.00. */
  value_cents: number | null;
  /** The day CSC got it, or expects to. Planning counts it from this day; empty counts it from the start. */
  acquired_on: string | null;
  /** The day CSC sold, scrapped, or gave it away. Planning stops counting it on this day. Empty while CSC still has it. */
  disposed_on: string | null;
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
  /** The storage area where it's kept. */
  location_id: string | StorageAreas | null;
}

/** Something a sync noticed but didn't fix. A dismissed finding stays dismissed on later runs. */
export interface AuditFindings {
  id: string;
  /** Which sync found it. */
  source: string;
  /** What kind of problem, such as an unexpected group member. Each sync names its own. */
  kind: string;
  /** What the finding is about, such as a group's address or a person. */
  subject: string;
  detail: string;
  status: "open" | "approved" | "resolved" | "dismissed";
  /** Identifies the finding, so a dismissal survives the next run. */
  fingerprint: string;
}

/** A kind of boat offerings sail, such as Opti or 420. */
export interface BoatClasses {
  id: string;
  name: string;
  /** The most sailors one boat can safely take, such as 4 in an FJ. 0 for a powerboat. */
  max_capacity: number;
  /** Dry-storage area one boat takes. */
  footprint_sq_ft: string | null;
  /** Where the fuel and upkeep of CSC's own boats of the class are booked, such as Powerboats for a RIB. Empty books them to boat maintenance. */
  account_id: string | Accounts | null;
}

/** A boat's own details, sail or power: its class and sail number. Sailors' own boats aren't listed here. */
export interface Boats {
  id: string;
  /** The asset this boat is. Its kind must be Sailboat or Powerboat. */
  asset_id: string | Assets;
  /** Such as Opti, 420, or RIB. */
  boat_class_id: string | BoatClasses;
  /** A sailboat's, if it has one. */
  sail_number: string | null;
}

/** A program group that follows a calendar. */
export interface CalendarProgramGroups {
  id: string;
  calendar_id: string | Calendars;
  program_group_id: string | ProgramGroups;
}

/** Calendars of other organizations' events, such as regional regattas, holidays and school days off. A calendar with an iCal feed gets its events from the feed each night. */
export interface Calendars {
  id: string;
  /** Such as Seattle Public Schools or PNW regattas. */
  name: string;
  /** The color its events show in. */
  color: string | null;
  /** Who keeps it, such as a yacht club or a school district. Leave it empty for public holidays. */
  organization_id: string | Organizations | null;
  /** The address of its iCal feed, starting with https://. Its events are copied from the feed each night. Leave it empty to keep the calendar by hand. */
  feed_url: string | null;
  /** Shows its events on the website's calendar. */
  on_website: boolean;
  /** The program groups that follow it. Its events show on their calendars, in Sail Team and on the website. */
  program_groups: (string | CalendarProgramGroups)[];
  events: (string | Events)[];
  /** Set when the calendar is no longer kept. Sail Team and the website stop showing it. */
  archived_at: string | null;
}

/** A dated event, such as a season's race team. Copied from Clubspot, so edit it there. */
export interface ClubspotCamps {
  /** Clubspot's registration setting. Scheduled takes registrations only within its window. Empty on a camp from before Clubspot had it. */
  registration_status: "open" | "closed" | "scheduled" | null;
  /** When a scheduled camp starts taking registrations, from its default rule in Clubspot. */
  registration_opens_at: string | null;
  /** A scheduled camp's entry deadline, from its default rule in Clubspot. */
  registration_closes_at: string | null;
  /** Whether it, or any of its classes, takes registrations now. clubspot-sync works it out every hour. */
  registration_open: boolean;
  /** Clubspot's own ID for this row. */
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  archived: boolean;
  /** Shown on Clubspot's public pages. */
  public: boolean;
  /** Clubspot isn't taking registrations. */
  registration_closed: boolean;
  /** Clubspot hides how many spots are left. */
  hide_spots_left: boolean;
  /** When this camp last synced from Clubspot. Empty means never. */
  synced_through: string | null;
  /** How many syncs in a row found nothing new. The more there are, the less often the sync checks this camp, down to once a week. */
  quiet_runs: number;
  /** The account code this camp sells against in Clubspot. Empty means the camp has no accounting set up. */
  clubspot_sales_account: string | null;
}

/** An age or skill group within a camp. Copied from Clubspot, so edit it there. Only its program is set here. */
export interface ClubspotClasses {
  /** When it starts taking registrations, if it has a window of its own in Clubspot. Empty means it follows its camp's. */
  registration_opens_at: string | null;
  /** When it stops taking registrations, if it has a window of its own in Clubspot. Empty means it follows its camp's. */
  registration_closes_at: string | null;
  /** Whether it takes registrations now. clubspot-sync works it out every hour. */
  registration_open: boolean;
  /** Clubspot's own ID for this row. */
  id: string;
  camp_id: string | ClubspotCamps;
  name: string;
  /** The program of the class's offerings. The sync sets it from them. */
  program_id: string | Programs | null;
  /** The registrations signed up for this class. */
  registration_entries: (string | ClubspotRegistrationEntries)[];
}

/** A question a camp's registration form asks, such as School. Each camp has its own copy, so the same question can be worded differently from camp to camp. Copied from Clubspot. */
export interface ClubspotCustomFieldDefinitions {
  /** Clubspot's own ID for this row. */
  id: string;
  camp_id: string | ClubspotCamps;
  /** The question as Clubspot words it. It can be long. */
  label: string;
  /** Clubspot's kind of question: text, select, radio, or file upload. */
  field_type: string;
  required: boolean;
}

/** One registration's answer to a camp's question. Copied from Clubspot. */
export interface ClubspotCustomFieldResponses {
  /** Made from the registration's and the question's Clubspot IDs. */
  id: string;
  registration_id: string | ClubspotRegistrations;
  definition_id: string | ClubspotCustomFieldDefinitions;
  value: string | null;
}

/** How many sailors a class can take in a session. Copied from Clubspot, so edit it there. */
export interface ClubspotEntryCaps {
  /** Clubspot's own ID for this row. */
  id: string;
  class_id: string | ClubspotClasses;
  session_id: string | ClubspotSessions | null;
  cap: number;
}

/** A sailor as their Clubspot registration form gives them: guardians, emergency contacts, and medical answers. Copied from Clubspot. Edit the person in People instead. */
export interface ClubspotParticipants {
  /** Clubspot's own ID for this row. */
  id: string;
  person_id: string | People | null;
  last_sync_run_id: string | SyncRuns | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  gender: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  guardian_1_name: string | null;
  guardian_1_email: string | null;
  guardian_1_mobile: string | null;
  guardian_2_name: string | null;
  guardian_2_email: string | null;
  guardian_2_mobile: string | null;
  emergency_1_name: string | null;
  emergency_1_phone: string | null;
  emergency_1_email: string | null;
  emergency_1_relationship: string | null;
  emergency_2_name: string | null;
  emergency_2_phone: string | null;
  emergency_2_email: string | null;
  emergency_2_relationship: string | null;
  medical_conditions: string | null;
  medical_allergies: string | null;
  medical_medications: string | null;
  medical_last_tetanus: string | null;
  medical_physician_name: string | null;
  medical_physician_phone: string | null;
  /** As typed on the Clubspot form, so it may not be a number. */
  medical_weight: string | null;
  /** This participant's registrations. */
  registrations: (string | ClubspotRegistrations)[];
}

/** Which Clubspot registration questions fill in a field on a person's CRM record, such as School. Staff keep this list. */
export interface ClubspotPromotedFields {
  id: string;
  /** The field on a person's CRM record that the answers fill in. */
  target_field: "school" | "share_contact";
  /** The Clubspot questions, worded exactly as on the form, whose answers fill in this field. */
  labels: string[];
}

/** What a registration was charged and paid. Copied from Clubspot, so edit it there. */
export interface ClubspotRegistrationBilling {
  /** Clubspot's own ID for this row. */
  id: string;
  registration_id: string | ClubspotRegistrations;
  /** The total charged. In cents: 12500 is $125.00. */
  amount: number;
  /** Charged but not paid yet. In cents: 12500 is $125.00. */
  amount_pending: number;
  /** In cents: 12500 is $125.00. */
  amount_received: number;
  /** In cents: 12500 is $125.00. */
  amount_refunded: number;
  /** Approved on a card but not collected yet, as Clubspot reports it. In cents: 12500 is $125.00. */
  amount_capturable: number;
  /** Left to bill later, such as on a payment plan, as Clubspot reports it. In cents: 12500 is $125.00. */
  amount_deferred: number;
  /** How much of the amount left to bill later has been billed so far. In cents: 12500 is $125.00. */
  deferred_amount_billed: number;
  /** In cents: 12500 is $125.00. */
  discount: number;
  /** In cents: 12500 is $125.00. */
  processing_fee: number;
  /** Card processing fees the family paid on top. In cents: 12500 is $125.00. */
  processing_passed_on: number;
  /** Clubspot's own fee on this charge. In cents: 12500 is $125.00. */
  application_fee_amount: number;
  /** In cents: 12500 is $125.00. */
  tax: number;
  currency: string | null;
}

/** One session and class a registration signed up for. Copied from Clubspot. */
export interface ClubspotRegistrationEntries {
  /** Clubspot's own ID for this row. */
  id: string;
  registration_id: string | ClubspotRegistrations;
  session_id: string | ClubspotSessions;
  class_id: string | ClubspotClasses;
  status: "confirmed" | "waitlist" | "cancelled";
  /** The status exactly as Clubspot gives it. Use Status instead. */
  clubspot_status: string | null;
  confirmed_at: string | null;
  waitlist_number: number | null;
  accepted_from_waitlist: boolean | null;
  /** Clubspot's priority for this entry. Often empty. */
  priority: number | null;
}

/** One sailor's registration for a camp. Copied from Clubspot. */
export interface ClubspotRegistrations {
  /** Clubspot's own ID for this row. */
  id: string;
  camp_id: string | ClubspotCamps;
  registered_at: string;
  status: string;
  waiver_status: string | null;
  archived: boolean;
  /** Null means never answered - treated as not shared. */
  share_contact: boolean | null;
  participant_id: string | ClubspotParticipants;
  last_sync_run_id: string | SyncRuns | null;
  /** The sessions and classes this registration signed up for. */
  registration_entries: (string | ClubspotRegistrationEntries)[];
}

/** Which classes a session offers. Copied from Clubspot. */
export interface ClubspotSessionClasses {
  /** What the class costs in this session in Clubspot: its entry fee for the session, else the class's own. In cents: 12500 is $125.00. */
  fee_cents: number | null;
  /** Made from the session's and the class's Clubspot IDs. */
  id: string;
  session_id: string | ClubspotSessions;
  class_id: string | ClubspotClasses;
}

/** A dated part of a camp, such as one week. Copied from Clubspot, so edit it there. */
export interface ClubspotSessions {
  /** Clubspot's own ID for this row. */
  id: string;
  camp_id: string | ClubspotCamps;
  start_date: string | null;
  end_date: string | null;
  name: string | null;
  archived: boolean;
}

/** Every email and phone known for a person, from forms and from staff, not only their main ones. */
export interface ContactPoints {
  /** The last Clubspot form that gave this email or phone, if any. */
  participant_id: string | ClubspotParticipants | null;
  id: string;
  person_id: string | People;
  kind: "email" | "phone";
  value: string;
  /** The email or phone written the same way every time, so the sync can match it. */
  normalized: string;
  source: "form" | "staff";
  last_seen_at: string | null;
}

/** A person's guardians and emergency contacts, from their Clubspot forms. */
export interface Contacts {
  id: string;
  subject_id: string | People;
  contact_id: string | People;
  relationship_type: "guardian" | "emergency_contact";
  contact_order: number | null;
  relationship_detail: string | null;
}

/** Someone who works for CSC, as a volunteer or staff. Their terms say what they do. The website sees only the fields named for it. */
export interface CrewMembers {
  id: string;
  /** Each person is on Crew once. */
  person_id: string | People;
  /** Markdown. */
  website_bio: string | null;
  /** Kept in the Website folder, so anyone can see it. */
  website_photo: string | null;
  /** Shows their first and last name on the website. Off shows their first name only. */
  show_full_name: boolean;
  terms: (string | CrewTerms)[];
  qualifications: (string | CrewQualifications)[];
  /** Where the website shows them, while they hold a position. With none, it doesn't show them. */
  website_lists: (string | WebsiteCrew)[];
}

export interface CrewPositionQualifications {
  id: string;
  position_id: string | CrewPositions | null;
  qualification_id: string | Qualifications | null;
}

/** A job, such as Treasurer or Parent Coordinator. Each person in it holds a term. */
export interface CrewPositions {
  id: string;
  /** Such as Treasurer, Director 1A, or Parent Coordinator. */
  name: string;
  /** What the job is, and how someone is chosen for it. Markdown. */
  description: string | null;
  /** What someone in this position must hold. */
  qualifications: (string | CrewPositionQualifications)[];
  terms: (string | CrewTerms)[];
}

/** A qualification someone on Crew holds, such as first aid. A renewal is a new row, so the old one stays. */
export interface CrewQualifications {
  id: string;
  crew_member_id: string | CrewMembers;
  qualification_id: string | Qualifications;
  earned_on: string;
  /** Leave empty for one that doesn't expire. */
  expires_on: string | null;
  /** Such as a certificate number. */
  note: string | null;
}

/** One person in one position, from a start date to an end date. Ended terms are kept. */
export interface CrewTerms {
  id: string;
  crew_member_id: string | CrewMembers;
  position_id: string | CrewPositions;
  /** The program area the job is in, such as Summer for its director. */
  program_area_id: string | ProgramAreas | null;
  /** The first day. Leave empty if it began before anyone wrote it down. */
  starts_on: string | null;
  /** The last day. Leave empty while it goes on. */
  ends_on: string | null;
  /** The level they're paid at in this position. Leave empty if it's unpaid. */
  staff_level_id: string | StaffLevels | null;
  /** What they're paid an hour instead of their level's rate. Leave empty to use the level. In cents: 12500 is $125.00. */
  hourly_rate_cents: number | null;
  /** Whether they get a share of the profit. */
  profit_share: boolean;
  note: string | null;
  /** The race team the job is on, such as the team a Parent Coordinator helps. They're in its Google Group. */
  race_team_id: string | RaceTeams | null;
}

/** A boat class an event is for. */
export interface EventBoatClasses {
  id: string;
  event_id: string | Events;
  boat_class_id: string | BoatClasses;
}

/** The events on each calendar. An event from a calendar's feed changes when the feed does, so correct it there. Its venue, links, boat classes and note are yours to add. */
export interface Events {
  id: string;
  calendar_id: string | Calendars;
  name: string;
  starts_on: string;
  /** Leave it empty for a one-day event. */
  ends_on: string | null;
  /** Leave both times empty for an all-day event. */
  start_time: string | null;
  end_time: string | null;
  /** Where it's sailed. */
  venue_id: string | Venues | null;
  /** Its page, starting with https://. */
  event_url: string | null;
  /** Where sailors sign up, starting with https://. */
  registration_url: string | null;
  /** Its notice of race, starting with https://. */
  notice_of_race_url: string | null;
  /** The boat classes it's for. */
  boat_classes: (string | EventBoatClasses)[];
  note: string | null;
  /** Set when it's cancelled. It stays on the calendar, marked as cancelled. An event that drops out of its calendar's feed is marked for you. */
  archived_at: string | null;
  feed_uid: string | null;
}

/** The organization's plan for a year: an Operations Plan and a Program Plan for any of the program areas. Change it while it's a draft. Freezing it keeps it, and its plans, from changing. Pick a parent when you add one to copy its plans in. A checkpoint is a saved copy of a draft. */
export interface FinancialPlans {
  id: string;
  /** The organization the Financial Plan is for. */
  organization_id: string | Organizations;
  /** The year the Financial Plan is for. */
  fiscal_year: number;
  /** Such as 2027 budget as adopted. You can change it after it's frozen. */
  name: string;
  /** What it's for, such as "Reviewed with the board", or for a checkpoint, what it was saved before, such as "Before Summer staffing changes". Up to 280 characters. Bold, italic, code and links work. You can change it after it's frozen. */
  note: string | null;
  /** Set it to frozen to freeze the Financial Plan and its plans. A frozen one never changes, apart from its name, its note, the date it's active from, and whether it's archived. A checkpoint, a saved copy of a draft, never changes either. */
  status: "draft" | "frozen" | "checkpoint";
  /** The Financial Plan this one started as a copy of. Pick it when you add this one, and its plans are copied in. */
  parent_id: string | FinancialPlans | null;
  /** Set when the Financial Plan is frozen. */
  frozen_by: string | null;
  /** Set when the Financial Plan is frozen. */
  frozen_at: string | null;
  /** Who added the Financial Plan, or saved the checkpoint. */
  user_created: string | null;
  /** When the Financial Plan was added, or the checkpoint saved. Empty for one added before it was recorded. */
  date_created: string | null;
  /** The day the Financial Plan is in force from. Leave it empty for one that isn't active. On any day, the plan in force is the one for the year with the latest date on or before that day. A draft can be active. No two Financial Plans for a year can share a date. */
  effective_from: string | null;
  /** Set when the Financial Plan is archived, which hides it from Planning's list. Clear it to bring the plan back. The plan in force can't be archived. */
  archived_at: string | null;
  /** The organization's P&L. A draft's is worked out again a moment after each change to it. A frozen one's is worked out once, when it's frozen. One with none means working it out failed, and the logs say why. */
  results: (string | PlanResults)[];
  /** The plans it holds: one Operations Plan, and at most one Program Plan for each program area. Add or remove one only while it's a draft. */
  plans: (string | Plans)[];
}

/** The lines of IRS Form 990's revenue, expenses and balance sheet, which accounts are reported on. Only an admin changes them. */
export interface Form990Lines {
  id: string;
  part: "VIII" | "IX" | "X";
  /** Such as 2 or 11g. */
  line: string;
  /** The IRS's name for it. */
  name: string;
  /** The line it's part of, such as 11 for 11g. Empty for a line of its own. */
  parent_id: string | Form990Lines | null;
}

/** One row for each person the sync has seen in a program's Google Group. Set Removed at to stop the sync adding them back. Delete the row to let the sync add them again. */
export interface GoogleGroupMemberships {
  id: string;
  group_id: string | GoogleGroups;
  person_id: string | People;
  /** The address the sync added, kept for reading. The sync matches on person, and updates this when the person's email changes. */
  email: string;
  /** When the sync first saw this person in the group, whether it added them or they were already there. */
  added_at: string;
  /** Set when the person left or was taken out of the group. While set, the sync never adds them back. Delete the row to let it add them again. */
  removed_at: string | null;
}

/** One row for each Google Group: class and program groups, and others such as the staff list. Copied from Google Workspace. */
export interface GoogleGroups {
  id: string;
  /** The group's email address. */
  email: string;
  name: string | null;
  /** Which standard settings the sync gives this group. Empty means the group is left as someone set it up by hand. */
  settings_template: "announcement" | "crew" | "inbox" | "participants" | null;
  /** The group this one sits under, such as a class group's program group. Not used yet. */
  parent_id: string | GoogleGroups | null;
  /** Copied from Google Workspace. A change here isn't sent back. */
  description: string | null;
  /** Set when the group no longer exists in Google Workspace, and cleared if it comes back. */
  archived: boolean;
  /** The race teams that use this group. */
  race_teams: (string | RaceTeams)[];
}

export interface GroupMembers {
  id: string;
  group_id: string | Groups;
  /** Gets the group's policies through their login, once they have one. */
  person_id: string | People;
}

export interface GroupPolicies {
  id: string;
  group_id: string | Groups;
  /** Only a policy that groups may give. */
  policy_id: string;
}

/** A set of people, such as a committee, that gives its members one or more policies. It never sets a role. */
export interface Groups {
  id: string;
  name: string;
  description: string | null;
  /** The people in this group. Someone not yet in People is added there first. */
  members: (string | GroupMembers)[];
  /** The policies this group gives its members. */
  policies: (string | GroupPolicies)[];
  /** Its members become exactly this group's members: the Google sync adds and takes out people, but never a manager or owner. */
  google_group_id: string | GoogleGroups | null;
}

/** A sailor and everyone listed as their parent, together with the parents' other children. Made from the Clubspot sign-ups, so change who's in one by fixing the people and their parents. */
export interface Households {
  id: string;
  /** Everyone in the household. */
  members: (string | People)[];
  /** Whether the household's adults share their email and phone with the teams they're on. Blank means never answered, which counts as not shared. A child's own email and phone are never shared. */
  share_contact: boolean | null;
  date_created: string | null;
}

/** The Links page in Sail Team. Drag the rows to change their order. */
export interface Links {
  id: string;
  title: string;
  /** The page's address, starting with https://. */
  url: string;
  /** A line under the title, if it needs one. */
  note: string | null;
  sort: number | null;
  /** The page's own title, read from the page when the link is saved. */
  preview_title: string | null;
  /** The page's own summary, read from the page when the link is saved. */
  preview_description: string | null;
  /** The address of the page's own picture, read from the page when the link is saved. */
  preview_image: string | null;
  /** When the page was last read. Empty if it couldn't be read: save the link again to retry. */
  previewed_at: string | null;
}

/** A person's medical information, kept apart from People so only some staff see it. */
export interface MedicalProfiles {
  id: string;
  person_id: string | People;
  allergies: string | null;
  medications: string | null;
  conditions: string | null;
  physician_name: string | null;
  physician_phone: string | null;
  last_tetanus: string | null;
  /** A whole number, from the Clubspot form. */
  weight: number | null;
  /** When this profile last changed. */
  date_updated: string | null;
}

/** One day of the week an offering meets, and its times. Edited on the offering, as its schedule. */
export interface OfferingSchedule {
  id: string;
  offering_id: string | Offerings;
  /** The day it meets each week. */
  weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  start_time: string;
  end_time: string;
}

/** What CSC sells: one product for one dated period, such as Guppies week 3 of summer 2027. Clubspot's camps are built from these. */
export interface Offerings {
  /** Its class in Clubspot. Set once the class is made in Clubspot. */
  clubspot_class_id: string | ClubspotClasses | null;
  id: string;
  product_id: string | Products;
  /** What one sailor pays. In cents: 12500 is $125.00. */
  price_cents: number | null;
  /** The most enrollments it takes. Empty means no limit. */
  capacity: number | null;
  /** Set when it's cancelled. The website stops showing it. */
  archived_at: string | null;
  /** The days and times it meets each week, one row a day, such as Tuesday and Thursday 4:15–7:30 pm. */
  schedule: (string | OfferingSchedule)[];
  /** The session it's sold in, which gives it its name and dates. */
  session_id: string | Sessions;
  /** The term it's in, such as 2026 Spring. */
  term_id: string | Terms;
  /** How many sailors are confirmed. Counted from Clubspot each hour. */
  confirmed_count: number;
  registrations: (string | Registrations)[];
}

/** The account each cost the planning engine calculates is recorded in. One row per cost type. */
export interface OrganizationCostAccounts {
  id: string;
  organization_id: string | Organizations;
  cost_type:
    "coach_wages" | "salaries" | "payroll_tax" | "powerboats" | "boat_maintenance" | "resources" | "cogs" | "card_fees";
  account_id: string | Accounts;
}

/** Yacht clubs, class associations, regional organizers, governing bodies and sailing centers, and our own organizations, which keep their own books. Only an admin changes them. */
export interface Organizations {
  id: string;
  name: string;
  /** What people call it for short, such as its initials. */
  short_name: string | null;
  /** Ours keeps its own books and plans here. The rest are the clubs and organizers we sail with. A new organization starts as Ours, so change it for anyone else. */
  kind: "own" | "yacht_club" | "class_association" | "regional_organizer" | "governing_body" | "sailing_center";
  /** Its website's address, starting https://. */
  website: string | null;
  logo: string | null;
  /** The month the fiscal year starts in. Only for our own organizations. */
  fiscal_year_start_month: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | null;
}

/** One row for each person the club knows. */
export interface People {
  /** The logins this person signs in with. Usually one, sometimes none, and more for someone with several emails. */
  logins: string[];
  /** The Clubspot participants linked to this person. */
  participant_links: (string | ClubspotParticipants)[];
  /** Their place on Crew, if they have one. */
  crew_members: (string | CrewMembers)[];
  id: string;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  /** This person's guardians and emergency contacts. */
  my_contacts: (string | Contacts)[];
  gender: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  /** The people this person is a guardian or emergency contact for. */
  contact_for: (string | Contacts)[];
  /** Every email and phone known for this person. */
  contact_point_links: (string | ContactPoints)[];
  /** The school they sail for, in their own words, when it isn't on the list. Blank when a school is picked above. */
  school: string | null;
  /** What this adult last answered before households held the answer. Kept for reference only: the household's answer counts now. */
  share_contact: boolean | null;
  /** What this person is signed up for. */
  registrations: (string | Registrations)[];
  /** The name the club's apps show, if the person or their family gave one. Blank shows the first and last name. */
  display_name: string | null;
  /** Set by the Clubspot sync from the person's parents and children, so change those instead. */
  household_id: string | Households | null;
  /** The school they sail for, which may not be the one they attend. Blank, with a school in their own words below, means a school not on the list. */
  school_id: string | Schools | null;
}

/** One dated activity, such as a practice, a regatta day, or a travel day. */
export interface PlanActivities {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** Empty for an activity its block's offerings share, such as their setup or clean up. */
  offering_id: string | PlanOfferings | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  /** When its boats go on the water. Leave both times empty if they don't, as at anchor overnight. */
  on_water_start_time: string | null;
  /** When its boats come off the water. Fill in both times, or neither. */
  on_water_end_time: string | null;
  kind: "practice" | "regatta" | "clinic" | "travel" | "setup" | "clean_up";
  uses_boats: boolean;
  /** The block whose offerings share the costs of its activities with no offering, such as their setup. */
  block_id: string | PlanActivityBlocks | null;
}

/** Activities on one date whose offerings share the costs of the ones with no offering, such as Summer Camp's setup and powerboats on July 13. A block with no offerings, such as camp setup, names the program area that pays for it. */
export interface PlanActivityBlocks {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  date: string;
  /** Such as Guppies and Minnows, morning. */
  name: string;
  /** At most this many of its sailors are on the water at once, such as 6 at a regatta. Coaches and boats are counted for them. Empty: every sailor. */
  on_water_cap: number | null;
  /** The share of its sailors on the water at once. 0.6 means 60%. With a most too, the smaller counts. Empty: every sailor. */
  on_water_share: string | null;
  /** The program area that pays for the block when it has no offerings, such as Summer for camp setup. Its costs are shared among the area's offerings. Leave it empty when the block has offerings: they pay. */
  program_area_id: string | ProgramAreas | null;
}

/** Boats of one class an activity uses, and who supplies them. */
export interface PlanActivityBoats {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  activity_id: string | PlanActivities;
  boat_class_id: string | BoatClasses;
  /** How many boats of the class the provider supplies. */
  count: number;
  /** Who supplies these boats, from the Operations Plan's boat providers. */
  provider_id: string | PlanBoatProviders;
}

/** A cost of an activity, such as airfare, lodging, miles, an entry fee or food: the whole amount. */
export interface PlanActivityCosts {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  activity_id: string | PlanActivities;
  /** What it pays for, such as Food or Airfare. */
  name: string;
  /** Where it's booked. Leave it empty for a cost at a rate, which is booked to the rate's account. */
  account_id: string | Accounts | null;
  /** The whole cost, such as 9 people's food at $50 each: $450. Leave it empty for a cost at a rate. In cents: 45000 is $450.00. */
  amount_cents: number | null;
  /** A standard price from the Operations Plan, such as Lodging, a night. The cost is its quantity at this rate. */
  rate_id: string | PlanRates | null;
  /** How many at the rate, such as 6 for 3 nights for 2 staff. Only a cost at a rate uses it. */
  quantity: string;
}

/** Who works an activity: a number of staff at one staff level, or a salaried position. */
export interface PlanActivityStaff {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  activity_id: string | PlanActivities;
  /** For staff at a staff level. Leave it empty for a salaried position. */
  staff_level_id: string | StaffLevels | null;
  /** For a salaried position, from the Operations Plan. Leave it empty for staff at a staff level. */
  position_id: string | PlanSalariedPositions | null;
  /** How many. A salaried position is 1. */
  count: number;
  /** For a salaried position: out of their salary, or by the hour at their own hourly rate, on top of it. */
  pay: "salary" | "hourly" | null;
}

/** What one of a provider's boats of a class costs a day. A class with no rate is free. */
export interface PlanBoatProviderRates {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  provider_id: string | PlanBoatProviders;
  boat_class_id: string | BoatClasses;
  /** What one boat of the class costs for each day it's out. In cents: 12500 is $125.00. */
  per_day_cents: number;
}

/** Who supplies an activity's boats, such as CSC, a charter company, participants or a regatta host. */
export interface PlanBoatProviders {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** Such as CSC, Participants or Regatta host. */
  name: string;
  /** Its boats are CSC's: they count against CSC's boats on the asset list, and cost upkeep and fuel each hour on the water. */
  owned_by_organization: boolean;
  /** What one of its boats of each class costs a day. A class with no rate is free. */
  rates: (string | PlanBoatProviderRates)[];
}

/** What an hour on the water costs in upkeep and fuel, for each class of CSC's own boats. */
export interface PlanBoatRates {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  boat_class_id: string | BoatClasses;
  /** Upkeep for each hour one of CSC's boats of the class is on the water. In cents: 12500 is $125.00. */
  maintenance_per_boat_hour_cents: number;
  /** Fuel for each hour one of CSC's boats of the class is on the water. In cents: 12500 is $125.00. */
  fuel_per_hour_cents: number | null;
}

/** The programs a bonus owner earns a bonus on, with the owner's rates for each. */
export interface PlanBonusOwnerProducts {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  bonus_owner_id: string | PlanBonusOwners;
  product_id: string | Products;
  /** The share of the program's bonus base the owner earns. 0.05 means 5%. */
  bonus_rate: string;
  /** A set charge on the program's direct costs, less scholarships and the owner's salary and its taxes, that its bonus base takes for shared costs in place of indirect costs, so no other program's year changes the bonus. 0.35 means 35%. It may be 0. */
  shared_cost_rate: string;
}

/** A role, such as a program area's director, that earns a bonus on the products it owns. */
export interface PlanBonusOwners {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  role_name: string;
  account_id: string | Accounts;
  /** The salaried position this bonus pays, if any, from the Operations Plan. */
  position_id: string | PlanSalariedPositions | null;
  /** Term it's paid in. Empty: every term. */
  term_id: string | PlanTerms | null;
}

/** A cost or revenue entered as an amount. */
export interface PlanBudgetLines {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  name: string;
  /** A capital purchase, on an asset account, goes in the capital list instead. */
  account_id: string | Accounts;
  function: "program" | "management" | "fundraising" | null;
  cost_center_type: "offering" | "product" | "program_area" | "pool" | "fundraising" | "org";
  /** Who the cost is charged to: the ID of an offering, a pool, a product or a program area, from the end of its page's web address. Leave it empty for Fundraising or the whole organization. */
  cost_center_id: string | null;
  /** In cents: 12500 is $125.00. */
  amount_cents: number;
  fiscal_year: number;
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
}

/** Something lasting CSC means to buy, ranked with the most needed first. */
export interface PlanCapitalItems {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** What to buy, such as a powerboat. */
  name: string;
  /** In cents: 12500 is $125.00. */
  amount_cents: number;
  /** The asset account it goes on, such as Equipment. */
  account_id: string | Accounts;
  /** 1 is the most needed. Left empty, it goes last. Drag rows in the table to reorder them. */
  sort: number;
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
  /** A quote or listing for it, as a web address. */
  link: string | null;
}

/** A day the organization is closed, such as Labor Day. The P&L warns about an activity on one. */
export interface PlanClosedDates {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  date: string;
  /** Why it's closed, such as Labor Day. */
  name: string;
}

/** Labor not tied to an activity, such as training, priced at a staff level. */
export interface PlanLaborLines {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  name: string;
  cost_center_type: "offering" | "product" | "program_area" | "pool" | "fundraising";
  /** Who the cost is charged to: the ID of an offering, a pool, a product or a program area, from the end of its page's web address. Leave it empty for Fundraising. */
  cost_center_id: string | null;
  /** Who does the work. */
  staff_level_id: string | StaffLevels | null;
  hours: string;
  account_id: string | Accounts;
  function: "program" | "management" | "fundraising" | null;
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
}

/** A product sold for a period, such as a season or a week. */
export interface PlanOfferings {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** The catalog offering it became, an actual. Sync from plan sets it; empty for an offering not yet in the catalog. */
  offering_id: string | Offerings | null;
  /** The term it runs in, from the Operations Plan. */
  term_id: string | PlanTerms;
  /** The most enrollments it takes. Empty means its target enrollment. */
  capacity: number | null;
  /** Whole kids. Or set Fill rate instead. */
  target_enrollment: number | null;
  /** Per kid. In cents: 12500 is $125.00. */
  price_cents: number | null;
  /** Cost of goods sold, as a share of revenue. 0.1 means 10%. */
  cogs_rate: string | null;
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
  /** The program it runs, or the product it sells. Its catalog offering's, until every plan offering has its own. */
  product_id: string | Products | null;
  /** The planned session it runs in, which gives its name and dates. */
  plan_session_id: string | PlanSessions | null;
  /** The row in the Financial Plan this one was copied from, so Sync from plan finds the same planned row in each of a year's Financial Plans. It may be gone. */
  copied_from_id: string | null;
}

/** Each tax the organization pays on its staff this year, such as Social Security or L&I, charged the way it's collected. */
export interface PlanPayrollTaxes {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** As it reads on the P&L, such as "Social Security" or "L&I". */
  name: string;
  /** For a tax on wages: its share of every wage. 0.062 means 6.2%. Leave it empty for a tax by the hour. */
  wage_share: string | null;
  /** For a tax by the hour, such as L&I: the employer's cost for each paid hour, less what staff pay. In cents: 45.235 is $0.45235. Leave it empty for a tax on wages. */
  hourly_cents: string | null;
  sort: number | null;
}

/** An indirect cost pool, such as Management and general. Its costs are allocated to the programs' offerings by their share of MTDC (modified total direct costs). */
export interface PlanPools {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  name: string;
  /** The function of every line in it, such as Program for program admin. Its shares on the offerings keep it. */
  function: "program" | "management" | "fundraising";
}

/** A program's settings in a Program Plan: the staff level that coaches it, how many sailors each coach can take, and its note. */
export interface PlanPrograms {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** The program. */
  product_id: string | Products;
  /** The staff level that coaches it. */
  staff_level_id: string | StaffLevels | null;
  /** How many sailors one coach at its staff level can safely take. */
  sailors_per_coach: string | null;
  /** How many of its sailboats on the water one powerboat can safely watch. US Sailing's ratios differ by the sailors' experience. Leave it empty if it needs no powerboats. */
  sailboats_per_powerboat: string | null;
  /** The program's rules and intent, for whoever plans it. Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
}

/** A standard price for the year, such as lodging a night or mileage a mile. An activity's cost can use one. */
export interface PlanRates {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** What it prices, and for one of what, such as Lodging, a night. */
  name: string;
  /** For one. In cents: 15000 is $150.00. */
  amount_cents: number;
  /** Where a cost at this rate is booked. */
  account_id: string | Accounts;
  /** What the rate is for, as it reads after a number, such as nights, miles or people. */
  unit: string;
}

/** What a bonus base counts of each line on its offerings, and what it leaves out. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultBonusLines {
  id: string;
  /** The bonus, in its term, whose base reads the line. */
  bonus_id: string | PlanResultBonuses;
  /** The line the base reads. Empty for an offering's shared costs with no indirect cost lines to split them over. */
  line_id: string | PlanResultLines | null;
  /** For a row with no line, the offering whose shared costs it is. */
  offering_id: string | null;
  /** What the base counts of the line: for an indirect cost, its part of the shared costs in its place. In cents: 12500 is $125.00. */
  counted_cents: number;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  counted_explanation: string | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  left_out_explanation: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in, or about. */
  plan_id: string | Plans | null;
  /** Why the base leaves out the rest of the line, when it leaves out any. */
  left_out_reason: "scholarship" | "owner_pay" | "owner_pay_taxes" | "indirect_costs" | "bonus" | null;
  /** For a share, the cost it's a share of. */
  shared_cost_id: string | PlanResultSharedCosts | null;
  /** For a share of a program's shared costs, the program. */
  bonus_program_id: string | PlanResultBonusPrograms | null;
  /** For a share, its share of the whole. 0.125 means 12.5%. */
  share_percent: string | null;
  /** For a share, what its share is by, such as 20 target enrollment, or an MTDC in cents. */
  share_basis: string | null;
  /** How far the amount is from what its values give, from rounding to the cent. In cents: 1 is $0.01. */
  rounding_cents: number | null;
}

/** Each program's part of a bonus in a Financial Plan: its bonus base, its shared costs, and its part of the bonus. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultBonusPrograms {
  id: string;
  /** The bonus, in its term, that this is a program's part of. */
  bonus_id: string | PlanResultBonuses;
  /** The program, by id. */
  product_id: string | null;
  /** Its offerings' revenue, and anything on the program. In cents: 12500 is $125.00. */
  revenue_cents: number;
  /** Its direct costs as its bonus base counts them: no scholarships, none of the owner's own salary or its taxes, and no bonus. In cents: 12500 is $125.00. */
  direct_cents: number;
  /** Its shared cost rate. 0.35 means 35%. */
  shared_cost_rate: string;
  /** Its shared cost rate × its bonus direct costs, which its bonus base takes in place of indirect costs. In cents: 12500 is $125.00. */
  shared_cents: number;
  /** Revenue − direct costs − shared costs, which can be below zero. In cents: 12500 is $125.00. */
  base_cents: number;
  /** Its part of the bonus, or nothing when its bonus base is at or below zero. In cents: 12500 is $125.00. */
  bonus_cents: number;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  shared_explanation: string | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  bonus_explanation: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in, or about. */
  plan_id: string | Plans | null;
  /** Its bonus base as a share of every bonus base above zero in the bonus, which its part of the bonus is. 0.4 means 40%. */
  share_percent: string | null;
  /** How far its part is from its share of the bonus, from rounding to the cent. In cents: 1 is $0.01. */
  rounding_cents: number | null;
}

/** Each bonus in a Financial Plan, for each term, and for the offerings in no term on the year. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultBonuses {
  id: string;
  /** The bonus's role, such as Director. */
  name: string;
  term_id: string | null;
  /** The term it's paid on. Empty for the offerings in no term, such as Adult Learn to Sail, whose bonus is worked out on the year. */
  term_name: string | null;
  /** The term's first day, which puts the terms in order. */
  term_starts_on: string | null;
  /** The bonus rate of every program in it, or empty when they differ. 0.05 means 5%. */
  bonus_rate: string | null;
  /** The net of its products in the term, which the bonus is figured on. In cents: 12500 is $125.00. */
  net_cents: number;
  /** Its rate × the net, or nothing when the net is a loss. In cents: 12500 is $125.00. */
  bonus_cents: number;
  bonus_owner_id: string;
  program_area_id: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in, or about. */
  plan_id: string | Plans | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  bonus_explanation: string | null;
}

/** The capital list in rank order, in a Financial Plan, with what the year's money covers. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultCapital {
  id: string;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** 1 is the most needed. */
  rank: number | null;
  item_id: string;
  name: string | null;
  /** In cents: 12500 is $125.00. */
  amount_cents: number | null;
  /** This and everything ranked above it. In cents: 12500 is $125.00. */
  running_cents: number | null;
  /** Whether what's left after operations and fundraising covers it, with everything ranked above it. */
  funded: boolean | null;
}

/** Each cost and revenue line in a Financial Plan's P&L. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultLines {
  id: string;
  cost_center_type: "offering" | "product" | "program_area" | "pool" | "fundraising" | "org";
  cost_center_id: string | null;
  cost_center_name: string;
  account_id: string | Accounts;
  function: "program" | "management" | "fundraising" | null;
  /** Always positive: the account says whether it's revenue or a cost. In cents: 12500 is $125.00. */
  amount_cents: number;
  /** The engine's key for the line. */
  line: string;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  explanation: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in, or about. */
  plan_id: string | Plans | null;
  /** What the line is, in plain words, such as Payroll tax. */
  line_name: string | null;
  pool_id: string | null;
  /** The kind of line, the same on every offering, which lines added up across offerings are grouped by. */
  line_kind: string | null;
  /** How the amount is calculated: entered by a planner, a quantity at a rate, a percent of another amount, or a share of a cost split among several. */
  calculated_as: "entered" | "quantity_at_rate" | "percent_of_amount" | "share" | null;
  /** How many, such as 87.5 hours. A share holds its part of the whole's. Several parts at different rates add up their quantities, with no rate. */
  quantity: string | null;
  /** What the quantity counts, such as hours, boat hours, boat days or enrollments. */
  quantity_unit: string | null;
  /** The rate for one unit, when every part has the same one. Empty for a blend of rates, which reads as an average. In cents: 2000 is $20.00, and 45.235 is $0.45235. */
  unit_rate_cents: string | null;
  /** For a percent of an amount, the percent. 0.062 means 6.2%. */
  percent_rate: string | null;
  /** For a percent of an amount, that amount. In cents: 12500 is $125.00. */
  percent_of_cents: number | null;
  /** What the amount a percent is of is, such as wages or revenue. */
  percent_of: string | null;
  /** For a share, the cost it's a share of. */
  shared_cost_id: string | PlanResultSharedCosts | null;
  /** For a share of a salary, the position whose salary it is. */
  position_result_id: string | PlanResultPositions | null;
  /** For a share of a bonus, the program whose part of the bonus it is. */
  bonus_program_id: string | PlanResultBonusPrograms | null;
  /** For a share, its share of the whole. 0.125 means 12.5%. */
  share_percent: string | null;
  /** For a share, what its share is by, such as 20 target enrollment, or an MTDC in cents. */
  share_basis: string | null;
  /** How far the amount is from what its values give, from rounding to the cent. In cents: 1 is $0.01. */
  rounding_cents: number | null;
}

/** A Financial Plan's P&L for each offering, product, and program area. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultPnl {
  id: string;
  level: "offering" | "product" | "program_area" | "program_area_term";
  subject_id: string;
  name: string;
  /** In cents: 12500 is $125.00. */
  revenue_cents: number;
  /** In cents: 12500 is $125.00. */
  expense_cents: number;
  /** In cents: 12500 is $125.00. */
  net_cents: number;
  /** Modified total direct costs: direct costs less those on accounts excluded from MTDC, which indirect costs are allocated by. In cents: 12500 is $125.00. */
  mtdc_cents: number;
  enrollment: number;
  days: number;
  sailor_days: number;
  /** The time of its activities other than travel, setup and clean up, start to end, and of those its blocks share. A product's or program area's adds up its offerings'. */
  activity_hours: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in, or about. */
  plan_id: string | Plans | null;
  term_id: string | null;
  /** For a program area by term, the term. Empty for its offerings in no term, such as Adult Learn to Sail. */
  term_name: string | null;
  /** The term's first day, which puts the terms in order. */
  term_starts_on: string | null;
  /** The most participants an offering's allocated boats can seat, with every other offering in its activity blocks full. Empty for a product or program area, or when none of its activities use boats. */
  allocated_capacity: number | null;
  /** The fewest enrollments, up to its capacity, at which an offering pays for itself, with its indirect costs at its rate. Empty when it doesn't even when full, and for a product or program area. */
  breakeven_enrollment: number | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  revenue_explanation: string | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  expense_explanation: string | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  breakeven_explanation: string | null;
  /** Its programs' MTDC (modified total direct costs) as a share of every program's, which its indirect costs are. 0.125 means 12.5%. */
  indirect_share_percent: string | null;
  /** Revenue at break even, or at capacity when it never breaks even. In cents: 12500 is $125.00. */
  breakeven_revenue_cents: number | null;
  /** Costs at break even, or at capacity when it never breaks even. In cents: 12500 is $125.00. */
  breakeven_costs_cents: number | null;
  /** Revenue at one enrollment fewer than break even. In cents: 12500 is $125.00. */
  short_revenue_cents: number | null;
  /** Costs at one enrollment fewer than break even. In cents: 12500 is $125.00. */
  short_costs_cents: number | null;
}

/** Each salaried position's pay for the year, in a Financial Plan. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultPositions {
  id: string;
  position_id: string;
  name: string;
  /** In cents: 12500 is $125.00. */
  salary_cents: number;
  salaried_coaching_hours: string;
  /** In cents: 12500 is $125.00. */
  salaried_coaching_cents: number;
  hourly_coaching_hours: string;
  /** In cents: 12500 is $125.00. */
  hourly_coaching_cents: number;
  booking_hours: string;
  /** In cents: 12500 is $125.00. */
  booking_cents: number;
  /** In cents: 12500 is $125.00. */
  bonus_cents: number;
  /** Salary, hourly coaching wages, and bonus. In cents: 12500 is $125.00. */
  total_pay_cents: number;
  /** The year's payroll tax on the total pay. In cents: 12500 is $125.00. */
  payroll_tax_cents: number;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** Hours another coach would cover while this position coaches two or more groups at once: for three groups at once, two coaches. */
  double_booked_hours: string | null;
  /** Dates this position coaches two or more groups at once. */
  double_booked_dates: number | null;
  /** How the amount was calculated, in words, kept only in results worked out before the engine stored its values in the fields beside it. Newer results leave it empty. */
  total_pay_explanation: string | null;
}

/** Each cost the planning engine splits into shares, such as a shared activity's coach wages or a pool's insurance. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultSharedCosts {
  id: string;
  /** What the cost is, such as Coach wages or Insurance. */
  name: string | null;
  /** The whole cost, before it's split. In cents: 12500 is $125.00. */
  amount_cents: number | null;
  /** What its shares are by. */
  split_by:
    | "target_enrollment"
    | "own_mtdc"
    | "mtdc"
    | "revenue"
    | "boats"
    | "bonus_direct_costs"
    | "indirect_costs"
    | "evenly"
    | null;
  /** Everything its shares are by, such as 160 target enrollment, or every program's MTDC in cents. */
  split_total: string | null;
  /** How the amount is calculated: entered by a planner, a quantity at a rate, a percent of another amount, or a share of a cost split among several. */
  calculated_as: "entered" | "quantity_at_rate" | "percent_of_amount" | "share" | null;
  /** How many, such as 87.5 hours. A share holds its part of the whole's. Several parts at different rates add up their quantities, with no rate. */
  quantity: string | null;
  /** What the quantity counts, such as hours, boat hours, boat days or enrollments. */
  quantity_unit: string | null;
  /** The rate for one unit, when every part has the same one. Empty for a blend of rates, which reads as an average. In cents: 2000 is $20.00, and 45.235 is $0.45235. */
  unit_rate_cents: string | null;
  /** For a percent of an amount, the percent. 0.062 means 6.2%. */
  percent_rate: string | null;
  /** For a percent of an amount, that amount. In cents: 12500 is $125.00. */
  percent_of_cents: number | null;
  /** What the amount a percent is of is, such as wages or revenue. */
  percent_of: string | null;
  /** For a share, the cost it's a share of. */
  shared_cost_id: string | PlanResultSharedCosts | null;
  /** For a share of a salary, the position whose salary it is. */
  position_result_id: string | PlanResultPositions | null;
  /** For a bonus base's shared costs, the program whose shared costs they are. */
  bonus_program_id: string | PlanResultBonusPrograms | null;
  /** For a share, its share of the whole. 0.125 means 12.5%. */
  share_percent: string | null;
  /** For a share, what its share is by, such as 20 target enrollment, or an MTDC in cents. */
  share_basis: string | null;
  /** How far the amount is from what its values give, from rounding to the cent. In cents: 1 is $0.01. */
  rounding_cents: number | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in. */
  plan_id: string | Plans | null;
}

/** What a Financial Plan's P&L warns about. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResultWarnings {
  id: string;
  /** The kind of warning. */
  code: string;
  message: string;
  subject_id: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
  /** The plan it's charged in, or about. */
  plan_id: string | Plans | null;
  /** The date it's about. */
  date: string | null;
  /** Allocation: the blocks break a limit, or run on a closed day. Data: a row is missing or wrong. */
  category: "allocation" | "data" | null;
  /** Error: the plan can't run as allocated for the sailors expected. Warning: something to check, such as too few boats if every offering fills. */
  severity: "warning" | "error" | null;
}

/** A Financial Plan's totals for the organization. A draft's are worked out again a moment after each change to it, and a frozen one's when it's frozen, and then never change. */
export interface PlanResults {
  id: string;
  calculated_at: string;
  /** The version of the planning engine that worked these numbers out. */
  platform_version: string | null;
  /** Every revenue line, with sales net of cost of goods sold. In cents: 12500 is $125.00. */
  revenue_cents: number;
  /** Every expense line but cost of goods sold. In cents: 12500 is $125.00. */
  expenses_cents: number;
  /** Revenue less expenses. In cents: 12500 is $125.00. */
  change_in_net_assets_cents: number;
  /** Every line on an asset account. In cents: 12500 is $125.00. */
  capital_purchases_cents: number;
  /** Change in net assets less capital purchases. In cents: 12500 is $125.00. */
  net_change_in_cash_cents: number;
  /** Everything in every indirect cost pool. Empty for results calculated before it was stored. In cents: 12500 is $125.00. */
  indirect_cents: number | null;
  /** Every program offering's MTDC (modified total direct costs), which the indirect costs are allocated by. Empty for results calculated before it was stored. In cents: 12500 is $125.00. */
  program_mtdc_cents: number | null;
  /** The year's indirect cost rate: indirect costs ÷ programs' MTDC. 0.28 means 28%. Empty with no program MTDC, and for results calculated before it was stored. */
  indirect_cost_rate: string | null;
  /** The Financial Plan these results are for. */
  financial_plan_id: string | FinancialPlans;
}

/** A charge set as a share of each offering's revenue, such as scholarships or card fees. Operations Plan only. */
export interface PlanRevenueCharges {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  name: string;
  /** The share of each offering's revenue: 0.02 means 2%. */
  rate: string;
  /** The kinds of product it applies to. Empty applies it to none. */
  product_kinds: ("program" | "charter" | "storage_lease" | "merchandise" | "event_hosting" | "other")[] | null;
  /** A revenue account adds revenue, such as card fees families pay. An expense account adds a cost. */
  account_id: string | Accounts;
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
}

/** Hours of a salaried position's year, booked to a product, a program area, or an indirect cost pool such as Management and general. Its salary is split over these hours and the hours it coaches on salary. */
export interface PlanSalariedBookings {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  position_id: string | PlanSalariedPositions;
  /** The product the hours are for. Set one of the product, the program area and the pool. */
  product_id: string | Products | null;
  /** The program area the hours are for, shared among its offerings. Set one of the product, the program area and the pool. */
  program_area_id: string | ProgramAreas | null;
  /** The indirect cost pool the hours are for, such as Management and general. Set one of the product, the program area and the pool. */
  pool_id: string | PlanPools | null;
  hours: string;
}

/** A salaried position. Its salary is split over the hours booked to it in Salaried bookings, and the hours it coaches on salary. */
export interface PlanSalariedPositions {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  name: string;
  /** In cents: 12500 is $125.00. */
  annual_salary_cents: number;
  /** What this position is paid an hour to coach an offering that pays its salaried coach by the hour, instead of the offering's coach level. Leave empty to use the level. In cents: 12500 is $125.00. */
  hourly_coaching_rate_cents: number | null;
  /** The person in the position, if it's filled. */
  person_id: string | People | null;
}

/** A planned session, such as Week 8 or Tuesdays & Thursdays, with its dates. Its plan's offerings run in it. Sync from plan makes the catalog's session from it. */
export interface PlanSessions {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** What families pick, such as Week 8, Tuesdays & Thursdays, or Fall. No program and no year. */
  name: string;
  /** Its first day. */
  starts_on: string;
  /** Its last day. */
  ends_on: string;
  sort: number | null;
  /** The catalog session it became. Sync from plan sets it; empty until then. */
  session_id: string | Sessions | null;
  /** The row in the Financial Plan this one was copied from, so Sync from plan finds the same planned row in each of a year's Financial Plans. It may be gone. */
  copied_from_id: string | null;
}

/** What each staff level is paid an hour this year, such as a Senior Instructor's rate. */
export interface PlanStaffLevels {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  staff_level_id: string | StaffLevels | null;
  /** In cents: 12500 is $125.00. $0 for a volunteer. */
  hourly_rate_cents: number;
}

/** A part of the plan's year, such as Spring, or the whole year, with its first and last days. Every planned offering is in one of its Financial Plan's terms. */
export interface PlanTerms {
  id: string;
  /** The plan this row belongs to. */
  plan_id: string | Plans;
  /** Such as Spring or Fall, without the year. Leave it empty for the term that covers the whole year. Each name once in an Operations Plan. */
  name: string | null;
  /** Its first day. */
  starts_on: string;
  /** Its last day. */
  ends_on: string;
  /** The catalog term it became. Sync from plan sets it; empty until then. */
  term_id: string | Terms | null;
}

/** One part of a Financial Plan, with every row it holds: a program area's Program Plan, or the Operations Plan. */
export interface Plans {
  id: string;
  /** What you want that the plan's numbers don't capture, for your AI to fill in. Short notes, one a line, each up to 280 characters. Bold, italic, code and links work. */
  notes: string[] | null;
  /** The Financial Plan it's part of. It can't move to another. */
  financial_plan_id: string | FinancialPlans;
  kind: "program_area" | "operations";
  /** The program area the plan is for. Empty for the Operations Plan. */
  program_area_id: string | ProgramAreas | null;
}

/** A lasting thing the club sells. A program also has a row in Programs. */
export interface Products {
  id: string;
  name: string;
  /** A program also needs a row in Programs. Directus can't check that, so keep them matching. */
  kind: "program" | "charter" | "storage_lease" | "merchandise" | "event_hosting" | "other";
  /** Where the product's sales are booked, for a product in no program area. A product in a program area uses the area's revenue account. */
  revenue_account_id: string | Accounts | null;
  /** This product's program details, if it is a program. */
  programs: (string | Programs)[];
  /** The program area a program belongs to. Merchandise, storage, and charters belong to none. */
  program_area_id: string | ProgramAreas | null;
}

/** A part of the club's programs, such as Summer or Singlehanded, with its revenue account. People hold roles in it, such as Director. Each is one of the club's program services on Form 990 Part III. */
export interface ProgramAreas {
  id: string;
  name: string;
  /** Where the area's programs' fees are booked. */
  revenue_account_id: string | Accounts;
  /** The products in the area: its programs. */
  products: (string | Products)[];
}

/** A boat class a program's sailors can sail. */
export interface ProgramBoatClasses {
  id: string;
  program_id: string | Programs;
  boat_class_id: string | BoatClasses;
}

/** Programs that go together, such as Summer Camps, Youth Sailing or Opti Race Team, in a tree. A top-level group is a card on the website's home page. Not the same as a program area, which is how programs are planned and booked. */
export interface ProgramGroups {
  id: string;
  /** Such as Youth Sailing or Opti Race Team. */
  name: string;
  /** A race team has a roster, a Google Group, and coaches and Parent Coordinators. It also needs a row in Race teams. Directus can't check that, so keep them matching. */
  kind: "group" | "race_team";
  /** The group it's in, such as Junior Race Teams for Doublehanded Race Team, or Doublehanded Race Team for J Pod. Leave empty for a top-level group, such as Summer Camps. */
  parent_id: string | ProgramGroups | null;
  /** The groups in this one, such as the pods in Doublehanded Race Team. */
  children: (string | ProgramGroups)[];
  /** This group's race team details, if it's a race team. */
  race_teams: (string | RaceTeams)[];
  /** The programs in this group. */
  programs: (string | Programs)[];
  /** Where it comes in lists of groups, lowest first. Groups with none come after, by name. */
  sort: number | null;
  /** Set when the group stops running. Sail Team and the website stop showing it. */
  archived_at: string | null;
  /** The group's address: /summer-camps for summer-camps. Its page exists only when this is set. */
  website_slug: string | null;
  /** The text on its card. */
  website_summary: string | null;
  website_card_image: string | null;
  website_banner: string | null;
  /** Markdown, above what's in it. */
  website_body: string | null;
  /** Markdown, at the bottom of its page. */
  website_bottom: string | null;
  /** A quote from a family. Leave it empty for none. */
  website_testimonial: string | null;
  /** Photos shown on the group's page, in order. */
  website_gallery: (string | WebsiteProgramGroupGallery)[];
  website_faq_topics: (string | WebsiteProgramGroupFaqTopics)[];
  /** Who its page shows under Meet Our Crew, by name. A group with none shows the crew of the group it's part of. */
  website_crew: (string | WebsiteCrew)[];
}

/** A lasting program, such as Youth Camp, that staff link each Clubspot class to. Not the same as a Clubspot camp. */
export interface Programs {
  /** The Clubspot classes linked to this program. */
  classes: (string | ClubspotClasses)[];
  id: string;
  name: string;
  /** The product this program belongs to. Its kind must be Program. */
  product_id: string | Products;
  /** The program's color on calendars and charts in Sail Team. Leave it empty and it gets one of its own. */
  color: string | null;
  /** The boat classes its sailors can sail. When a class runs short, the boat checks count the others here that are spare that day. */
  boat_classes: (string | ProgramBoatClasses)[];
  /** The youngest a sailor can be. Empty means no minimum. */
  min_age: number | null;
  /** The oldest a sailor can be. Empty means no maximum, as for adults. */
  max_age: number | null;
  /** Where it comes in lists of programs, lowest first. Programs with none come after, by name. */
  sort: number | null;
  /** Set when the program stops running. Pickers, Sail Team, the plan and the website stop showing it. */
  archived_at: string | null;
  /** The group it's in, such as Youth Sailing or Opti Race Team. A program is in one group at most. */
  program_group_id: string | ProgramGroups | null;
  /** The program's address: /program/youth-sailing for youth-sailing. Its page exists only when this is set. */
  website_slug: string | null;
  /** The text on its card. */
  website_summary: string | null;
  website_card_image: string | null;
  website_banner: string | null;
  /** Markdown, above its dates and prices. */
  website_body: string | null;
  /** Markdown, at the bottom of its page. */
  website_bottom: string | null;
  /** A quote from a family. Leave it empty for none. */
  website_testimonial: string | null;
  /** Photos shown on the program's page, in order. */
  website_gallery: (string | WebsiteProgramGallery)[];
  website_faq_topics: (string | WebsiteProgramFaqTopics)[];
}

/** Holding one qualification also meets a requirement for another. */
export interface QualificationCovers {
  id: string;
  qualification_id: string | Qualifications;
  covers_id: string | Qualifications;
}

/** A certification a coach holds or an offering requires. */
export interface Qualifications {
  id: string;
  name: string;
  /** The qualifications this one satisfies a requirement for. */
  covers: (string | QualificationCovers)[];
}

/** The program groups that are race teams, each with a roster, a Google Group, and coaches and Parent Coordinators. */
export interface RaceTeams {
  id: string;
  /** The program group this team is. Its kind must be Race team. */
  program_group_id: string | ProgramGroups;
  /** Its coaches and Parent Coordinators, and anyone else with a job on it. */
  crew_terms: (string | CrewTerms)[];
  /** The team's Google Group. Its sailors, their parents, and the team's coaches and Parent Coordinators are its members. */
  google_group_id: string | GoogleGroups | null;
}

/** One person registered in one offering. The Clubspot sync makes one for each sailor in a class and session, so edit it in Clubspot. */
export interface Registrations {
  id: string;
  person_id: string | People;
  offering_id: string | Offerings;
  status: "confirmed" | "waitlist" | "cancelled";
  clubspot_entry_id: string | ClubspotRegistrationEntries;
}

/** The schools a sailor can sail for, which families pick from. A school's other names match what families typed on their Clubspot forms. */
export interface Schools {
  id: string;
  /** The school's name, as families see it in the list. */
  name: string;
  /** Other ways families write this school on their Clubspot forms. An answer matching the name or one of these, ignoring capitals and punctuation and counting a run of spaces as one, is this school. Anything else is kept as their own words. */
  aliases: string[] | null;
}

/** What a family signs up for, such as Week 8, Fall or Weekends only, with its dates. Each of its offerings is one program in it. */
export interface Sessions {
  /** The Clubspot camp families sign up for it in. Empty until it's in one. A session linked to a Clubspot session is in that session's camp. */
  clubspot_camp_id: string | ClubspotCamps | null;
  /** Its session in Clubspot, once linked. Each Clubspot session is one session here. */
  clubspot_session_id: string | ClubspotSessions | null;
  id: string;
  /** What families see, such as Week 8, Fall or Weekends only. No dates or program: those come from its dates and offerings. */
  name: string;
  /** Its first day. */
  starts_on: string;
  /** Its last day. */
  ends_on: string;
  /** The programs that run in it. */
  offerings: (string | Offerings)[];
  sort: number | null;
  /** Set when it's no longer offered. */
  archived_at: string | null;
}

/** A role at a grade, such as Senior Instructor. Each Financial Plan's Operations Plan sets its hourly rate. */
export interface StaffLevels {
  id: string;
  /** Such as Senior Instructor. A standard grade adds no word: Instructor. */
  name: string;
  /** Such as Instructor or Coach. */
  role_id: string | StaffRoles;
  /** Volunteer and Junior levels are usually unpaid, with a rate of $0. */
  grade: "volunteer" | "junior" | "standard" | "senior" | "head";
  /** Set when the level is no longer used for new work. It stays with anyone who has it. Clear it to use the level again. */
  archived_at: string | null;
}

/** A job staff are paid by the hour for, such as Instructor or Coach. Drag the rows to change the order planning lists them in. */
export interface StaffRoles {
  id: string;
  /** Such as Instructor, Coach, or Office. */
  name: string;
  sort: number | null;
}

/** Where CSC keeps its assets, such as Docks, Dry Storage or Yard Arm. */
export interface StorageAreas {
  id: string;
  name: string;
  /** Its usable area. */
  area_sq_ft: string | null;
  /** The assets kept here. */
  assets: (string | Assets)[];
  /** Up to 280 characters. Bold, italic, code and links work. */
  note: string | null;
}

/** Which syncs are running now. A sync holds its queue while it runs, so a second run waits its turn. Written by the syncs. */
export interface SyncLeases {
  id: string;
  /** Which sync's queue is held. A queue has one lease at a time. */
  queue: string;
  /** The running sync renews this every minute. Once it passes, the sync has stopped, and the next run takes the queue. */
  expires_at: string;
}

/** One row each time a sync runs. */
export interface SyncRuns {
  id: string;
  /** Which sync ran. */
  source: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "succeeded" | "failed";
  counts: unknown;
  error: string | null;
}

/** The work each sync has queued, run, or given up on. Written by the syncs. */
export interface SyncTasks {
  id: string;
  /** Which sync owns this task. */
  queue: string;
  /** What the task does, such as syncing one camp. Each sync names its own. */
  kind: string;
  /** What the task is about, such as a camp. Queuing the same thing again updates this row. */
  key: string;
  /** The task that queued this one, if any. */
  parent_id: string | SyncTasks | null;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  attempts: number;
  max_attempts: number;
  /** The task waits until this time. Empty means it can run now. */
  run_after: string | null;
  last_error: string | null;
  started_at: string | null;
  finished_at: string | null;
  /** Set once the task has failed too many times. It keeps retrying; this flags it for staff. */
  needs_attention: boolean;
}

/** A part of a year, such as 2026 Spring, or a whole year, such as 2026. Every offering is in one. Sync from plan makes them from the year's Operations Plan. */
export interface Terms {
  id: string;
  /** The year it's in, such as 2026. A winter that runs into the next year is in the year it starts. */
  year: number;
  /** Such as Spring or Fall, without the year. Leave it empty for the term that covers the whole year. */
  name: string | null;
  /** Its first day. */
  starts_on: string;
  /** Its last day. */
  ends_on: string;
  /** The offerings in it. */
  offerings: (string | Offerings)[];
  /** Set when it's no longer used. */
  archived_at: string | null;
}

/** Where events are sailed, and who runs each place. Only an admin changes them. */
export interface Venues {
  id: string;
  name: string;
  /** The organization that runs it. Leave it empty for a public marina. */
  organization_id: string | Organizations | null;
  /** Its street address, or where to find it. */
  address: string | null;
  /** Other names it goes by, such as on a regatta's notice of race. */
  aliases: string[] | null;
}

/** Every address people or programs may use to reach the website: its pages, calendar feeds and redirects. After each publish, each one that isn't archived is checked, and a broken one emails an alert. Add a short link or another domain here by hand. */
export interface WebsiteAddresses {
  id: string;
  /** The full address, such as https://cyccommunitysailing.org/donate. */
  url: string;
  /** A calendar feed is what a calendar app subscribes to. */
  kind: "page" | "redirect" | "feed";
  /** A row from the website is kept up to date after each publish. One added by hand is never changed. */
  source: "site" | "manual";
  /** The page's title, from the website. */
  title: string | null;
  /** Where a redirect must lead, in full. Leave out what follows a ? unless it matters. */
  target: string | null;
  /** The day it was first on this list. */
  first_seen: string | null;
  /** When it dropped off the website. It still has to work, usually by a redirect, unless it's archived. */
  gone_at: string | null;
  /** Set when it's fine for this address not to work. It's no longer checked. */
  archived_at: string | null;
}

/** Where a crew member shows on the website, on an Our Crew list or a program group's page. */
export interface WebsiteCrew {
  id: string;
  crew_member_id: string | CrewMembers;
  /** The list on Our Crew that shows them. Pick this or a program group, not both. */
  section_id: string | WebsiteCrewSections | null;
  /** The program group whose page shows them under Meet Our Crew. Pick this or an Our Crew list, not both. */
  program_group_id: string | ProgramGroups | null;
}

/** A list on Our Crew, such as the board. It shows, by name, the crew put on it who hold a position today. */
export interface WebsiteCrewSections {
  id: string;
  /** Such as Our Board of Directors. */
  title: string;
  sort: number | null;
  /** Who it shows, by name, while they hold a position. */
  crew: (string | WebsiteCrew)[];
}

/** Sets of questions and answers, which pages and program categories show. */
export interface WebsiteFaqTopics {
  id: string;
  /** Such as Summer Camp Other Questions. */
  title: string;
  /** The heading a page shows above it, such as Registration Questions. */
  heading: string | null;
  /** In the order the site shows them. */
  questions: (string | WebsiteFaqs)[];
}

/** One question and its answer. */
export interface WebsiteFaqs {
  id: string;
  topic_id: string | WebsiteFaqTopics;
  sort: number | null;
  question: string;
  /** Markdown. */
  answer: string | null;
}

export interface WebsitePageSections {
  id: string;
  page_id: string | WebsitePages;
  sort: number | null;
  title: string;
  image: string | null;
  /** Markdown. */
  body: string | null;
  action_label: string | null;
  /** A path on the site, such as /donate, or a full web address. */
  action_url: string | null;
}

/** The site's fixed pages, such as Donate and Contact Us. A page's slug is its address. */
export interface WebsitePages {
  id: string;
  /** The page's address: /donate for donate. The home page is home. */
  slug: string;
  title: string;
  /** One or two sentences, for search engines and link previews. */
  description: string | null;
  banner: string | null;
  image: string | null;
  /** Markdown. */
  body: string | null;
  action_label: string | null;
  /** A path on the site, such as /donate, or a full web address. */
  action_url: string | null;
  /** Blocks of text below the body, each with its own picture and button. */
  sections: (string | WebsitePageSections)[];
  faq_topics: (string | WebsitePagesFaqTopics)[];
}

export interface WebsitePagesFaqTopics {
  id: string;
  page_id: string | WebsitePages | null;
  topic_id: string | WebsiteFaqTopics | null;
  sort: number | null;
}

/** Policies, each at /policy/ and its slug. The site shows the latest version that has taken effect. */
export interface WebsitePolicies {
  id: string;
  /** The policy's address: /policy/sick-policy for sick-policy. */
  slug: string;
  title: string;
  sort: number | null;
  in_footer: boolean;
  versions: (string | WebsitePolicyVersions)[];
}

export interface WebsitePolicyVersions {
  id: string;
  policy_id: string | WebsitePolicies;
  title: string;
  effective: string;
  /** Markdown. */
  body: string | null;
}

export interface WebsiteProgramFaqTopics {
  id: string;
  program_id: string | Programs | null;
  topic_id: string | WebsiteFaqTopics | null;
  sort: number | null;
}

export interface WebsiteProgramGallery {
  id: string;
  program_id: string | Programs | null;
  file_id: string | null;
  sort: number | null;
}

export interface WebsiteProgramGroupFaqTopics {
  id: string;
  program_group_id: string | ProgramGroups | null;
  topic_id: string | WebsiteFaqTopics | null;
  sort: number | null;
}

export interface WebsiteProgramGroupGallery {
  id: string;
  program_group_id: string | ProgramGroups | null;
  file_id: string | null;
  sort: number | null;
}

/** What every page of the website shows: the menu, the footer, and the contact details. */
export interface WebsiteSettings {
  id: string;
  /** The center's name, as the site shows it. */
  name: string;
  /** One or two sentences about the center, for search engines and link previews. */
  description: string | null;
  email: string | null;
  phone: string | null;
  /** One line per line of the address. */
  address: string | null;
  /** A Google Maps link to the center. */
  map_url: string | null;
  /** The center's federal tax ID, which donors need. */
  ein: string | null;
  /** Shown in the footer, in this order. */
  social: unknown;
  /** Markdown. A banner across the top of every page. Leave it empty for none. */
  announcement: string | null;
  logo: string | null;
  /** The round logo. */
  badge: string | null;
  /** The top menu: each heading and the links under it, in order. */
  menu: unknown;
}

/** Sponsorship levels, on the Sponsorships page. */
export interface WebsiteSponsorLevels {
  id: string;
  name: string;
  /** In cents: 12500 is $125.00. */
  amount_cents: number;
  sort: number | null;
  /** Markdown. */
  benefits: string | null;
  sponsors: (string | WebsiteSponsors)[];
}

/** Sponsors, whose logos the Sponsorships page shows. */
export interface WebsiteSponsors {
  id: string;
  name: string;
  url: string | null;
  logo: string | null;
  level_id: string | WebsiteSponsorLevels | null;
  sort: number | null;
}

/** The fields we add to Directus's own. */
export interface DirectusUsers {
  /** The person who signs in with this login. It sees what their groups and family give them. */
  person_id: string | People | null;
}
