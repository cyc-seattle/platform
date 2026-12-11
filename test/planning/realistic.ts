// One plan shaped like a club's year: invented programs, rates and costs, every figure made up.
import type { PlanData } from "../../src/planning/index.ts";
import {
  A,
  activity,
  area,
  assetList,
  block,
  blocks,
  budgetLine,
  charge,
  emptyPlan,
  laborLine,
  offering,
  pool,
  position,
  product,
  program,
  payrollTax,
  cost,
  staffLevel,
  weekly,
  excludeFromMtdc,
  PROVIDER,
} from "./fixtures.ts";

const v = (id: string) => ({ id, plan_id: "v1" });

export function realisticPlan(): PlanData {
  const youth = area({ id: "youth", name: "Youth" });
  const adults = area({ id: "adults", name: "Adults" });
  const racing = product({ id: "youth-racing", name: "Youth Racing", program_area_id: youth.id });
  const camp = product({ id: "summer-camp", name: "Summer Camp", program_area_id: youth.id });
  const adult = product({ id: "adult-lts", name: "Adult Learn to Sail", program_area_id: adults.id });
  const charters = product({ id: "charters", name: "Charters", kind: "charter", revenue_account_id: A.charterRevenue });
  const storage = product({
    id: "storage",
    name: "Storage",
    kind: "storage_lease",
    revenue_account_id: A.charterRevenue,
  });
  const merch = product({ id: "merch", name: "Merchandise", kind: "merchandise" });

  const instructor1 = staffLevel({ ...v("level-i"), staff_level_id: "instructor", hourly_rate_cents: 2000 });
  const instructor2 = staffLevel({
    ...v("level-ii"),
    staff_level_id: "senior-instructor",
    hourly_rate_cents: 2600,
  });

  const fall = offering(racing.id, {
    ...v("racing-fall"),
    name: "Youth Racing Fall",
    starts_on: "2026-09-08",
    ends_on: "2026-11-15",
    capacity: 24,
    target_enrollment: 18,
    price_cents: 85_000,
  });
  const spring = offering(racing.id, {
    ...v("racing-spring"),
    name: "Youth Racing Spring",
    starts_on: "2027-03-02",
    ends_on: "2027-05-30",
    target_enrollment: 16,
    price_cents: 85_000,
  });
  const development = offering(racing.id, {
    ...v("racing-dev"),
    name: "Youth Development Spring",
    starts_on: "2027-03-02",
    ends_on: "2027-05-30",
    target_enrollment: 5,
    price_cents: 60_000,
  });
  const lts = offering(adult.id, {
    ...v("adult-lts-spring"),
    name: "Adult Learn to Sail",
    starts_on: "2027-05-01",
    ends_on: "2027-06-30",
    target_enrollment: 8,
    price_cents: 45_000,
  });
  const campWeeks = ["2027-06-14", "2027-06-21"].map((monday, i) =>
    offering(camp.id, {
      ...v(`camp-week-${i + 1}`),
      name: `Summer Camp week ${i + 1}`,
      starts_on: monday,
      ends_on: `2027-06-${String(Number(monday.slice(8)) + 4).padStart(2, "0")}`,
      capacity: 30,
      target_enrollment: 27,
      price_cents: 42_000,
    }),
  );
  const charterYear = offering(charters.id, {
    ...v("charters-year"),
    starts_on: "2026-07-01",
    ends_on: "2027-06-30",
    target_enrollment: 40,
    price_cents: 15_000,
  });
  const storageYear = offering(storage.id, {
    ...v("storage-year"),
    starts_on: "2026-07-01",
    ends_on: "2027-06-30",
    target_enrollment: 50,
    price_cents: 48_000,
  });
  const merchYear = offering(merch.id, {
    ...v("merch-year"),
    starts_on: "2026-07-01",
    ends_on: "2027-06-30",
    target_enrollment: 200,
    price_cents: 2500,
    cogs_rate: 0.5,
  });

  // A scheduling tool would enter these; here, every listed weekday in the offering's dates.
  const practice = (
    o: { id: string; starts_on: string; ends_on: string },
    weekdays: number[],
    start: string,
    end: string,
    extra: Parameters<typeof activity>[1] & { skip?: string[] } = {},
  ) => {
    const { skip = [], ...overrides } = extra;
    return weekly(o.id, weekdays, o.starts_on, o.ends_on, {
      start_time: start,
      end_time: end,
      ...overrides,
    }).filter((a) => !skip.includes(a.date));
  };

  const director = position({
    ...v("director"),
    name: "Program Director",
    annual_salary_cents: 7_000_000,
  });
  const facilities = position({
    ...v("facilities"),
    name: "Facilities Manager",
    annual_salary_cents: 5_200_000,
  });

  // What the planner, or their AI, gives each block: staff, powerboats, equipment and boats.
  const staff = (level: string, count: number) => ({ staff_level_id: level, count });
  const boats = (boat_class_id: string, count: number, sailorOwned = 0) => [
    { boat_class_id, count },
    ...(sailorOwned > 0 ? [{ boat_class_id, provider_id: PROVIDER.participants, count: sailorOwned }] : []),
  ];
  const ribs = (count: number, chartered = 0) => [
    { boat_class_id: "rib", count },
    ...(chartered > 0 ? [{ boat_class_id: "rib", provider_id: PROVIDER.charter, count: chartered }] : []),
  ];
  // Each block is given what a full program would use, and costs what its expected sailors use.
  const fallGiven = {
    staff: [staff(instructor2.staff_level_id, 4)],
    boats: [...boats("opti", 12, 2), ...boats("420", 4, 1), ...ribs(2)],
  };
  const fallPractices = practice(fall, [2, 4], "16:00", "18:30", { on_water_minutes: 120 });
  const regattas = ["2026-10-17", "2026-10-18"].map((date) =>
    activity(fall.id, { date, start_time: "09:00", end_time: "16:00", on_water_minutes: 294, kind: "regatta" }),
  );
  const travelDays = ["2026-10-16", "2026-10-19"].map((date) =>
    activity(fall.id, {
      date,
      start_time: "08:00",
      end_time: "12:00",
      kind: "travel",
    }),
  );
  const springSkip = { on_water_minutes: 120, skip: ["2027-04-13", "2027-04-15"] };
  const springPractices = practice(spring, [2, 4], "16:00", "18:30", springSkip);
  const devPractices = practice(development, [2, 4], "16:00", "18:30", springSkip);
  const ltsPractices = practice(lts, [6], "09:00", "13:00", { on_water_minutes: 192 });
  const campDays = campWeeks.flatMap((w) => practice(w, [1, 2, 3, 4, 5], "09:00", "15:00", { on_water_minutes: 216 }));
  const activities = [
    ...fallPractices,
    ...regattas,
    ...travelDays,
    ...springPractices,
    ...devPractices,
    ...ltsPractices,
    ...campDays,
  ];
  // Coaches set up for half an hour before, and clean up for half an hour after.
  const halfHours = { setup: 30, clean_up: 30 };
  const allocations = blocks(
    ...fallPractices.map((a) => block([a], fallGiven, { name: "Fall racing" }, halfHours)),
    ...regattas.map((a) =>
      block(
        [a],
        { ...fallGiven, boats: [...boats("opti", 12, 2), ...boats("420", 4, 1), ...ribs(1, 1)] },
        { name: "Regatta" },
      ),
    ),
    ...travelDays.map((a) =>
      block([a], { staff: [staff(instructor2.staff_level_id, 3)] }, { name: "Travel" }, { setup: 60 }),
    ),
    // Spring racing and development share their coaches, with the director among them.
    ...springPractices.map((a) =>
      block(
        [a, devPractices.find((d) => d.date === a.date)!],
        {
          staff: [{ position_id: director.id, count: 1 }, staff(instructor2.staff_level_id, 3)],
          boats: [...boats("opti", 11, 2), ...boats("420", 3, 1), ...ribs(2)],
        },
        { name: "Spring youth" },
        halfHours,
      ),
    ),
    ...ltsPractices.map((a) =>
      block(
        [a],
        { staff: [staff(instructor1.staff_level_id, 2)], boats: [...boats("keelboat", 2), ...ribs(1)] },
        { name: "Adult" },
        { setup: 15, clean_up: 15 },
      ),
    ),
    ...campDays.map((a) =>
      block(
        [a],
        { staff: [staff(instructor1.staff_level_id, 4)], boats: [...boats("opti", 30), ...ribs(4)] },
        { name: "Camp" },
        halfHours,
      ),
    ),
  );

  const ga = pool({ ...v("pool-ga"), name: "G&A" });
  const admin = pool({ ...v("pool-admin"), name: "Program admin", function: "program" });

  return emptyPlan({
    fiscal_year: 2027,
    organization: { id: "org", name: "A club", fiscal_year_start_month: 7 },
    products: [racing, camp, adult, charters, storage, merch],
    program_areas: [youth, adults],
    boat_classes: [
      { id: "opti", name: "Opti", max_capacity: 1, footprint_sq_ft: 40 },
      { id: "420", name: "420", max_capacity: 2, footprint_sq_ft: 90 },
      { id: "keelboat", name: "Keelboat", max_capacity: 4, footprint_sq_ft: 300 },
      { id: "rib", name: "RIB", max_capacity: 0, footprint_sq_ft: null, account_id: A.powerboats },
    ],
    ...assetList([
      { boat_class_id: "opti", count: 30 },
      { boat_class_id: "420", count: 10 },
      { boat_class_id: "keelboat", count: 3 },
      { boat_class_id: "rib", count: 4, kind: "powerboat" },
    ]),
    qualifications: [{ id: "q-race", name: "Race coach" }],
    plan_offerings: [fall, spring, development, lts, ...campWeeks, charterYear, storageYear, merchYear],
    plan_programs: [
      program(racing.id, {
        ...v("racing-settings"),
        staff_level_id: instructor2.staff_level_id,
        sailors_per_coach: 6,
        sailboats_per_powerboat: 10,
      }),
      program(camp.id, {
        ...v("camp-settings"),
        staff_level_id: instructor1.staff_level_id,
        sailors_per_coach: 8,
        sailboats_per_powerboat: 8,
      }),
      program(adult.id, {
        ...v("adult-settings"),
        staff_level_id: instructor1.staff_level_id,
        sailors_per_coach: 4,
        sailboats_per_powerboat: 6,
      }),
    ],
    plan_activities: activities,
    ...allocations,
    // The fall championship: 3 coaches × 2 nights at $150, and 300 miles at 67¢.
    plan_activity_costs: [
      cost(travelDays[0]!.id, { name: "Lodging", amount_cents: 3 * 2 * 15_000 }),
      cost(travelDays[0]!.id, { name: "Mileage", amount_cents: 300 * 67 }),
    ],
    plan_payroll_taxes: [
      payrollTax({ ...v("social-security"), name: "Social Security", wage_share: 0.062 }),
      payrollTax({ ...v("medicare"), name: "Medicare", wage_share: 0.0145 }),
      payrollTax({ ...v("wa-unemployment"), name: "WA unemployment", wage_share: 0.0027 }),
      payrollTax({ ...v("l-and-i"), name: "L&I", hourly_cents: 45.235 }),
    ],
    plan_revenue_charges: [
      charge({
        ...v("card-fees"),
        name: "Card fees",
        rate: 0.03,
        product_kinds: ["program", "charter", "storage_lease", "merchandise", "event_hosting", "other"],
      }),
    ],
    staff_roles: [{ id: "instructor-role", name: "Instructor", sort: 1 }],
    staff_levels: [
      { id: "instructor", name: "Instructor", role_id: "instructor-role", grade: "standard" },
      { id: "senior-instructor", name: "Senior Instructor", role_id: "instructor-role", grade: "senior" },
    ],
    plan_staff_levels: [instructor1, instructor2],
    plan_salaried_positions: [director, facilities],
    plan_salaried_bookings: [
      {
        ...v("director-camp"),
        position_id: director.id,
        product_id: camp.id,
        program_area_id: null,
        hours: 80,
      },
      { ...v("director-adults"), position_id: director.id, product_id: null, program_area_id: adults.id, hours: 1500 },
      {
        ...v("director-admin"),
        position_id: director.id,
        product_id: null,
        program_area_id: null,
        pool_id: admin.id,
        hours: 416,
      },
      {
        ...v("facilities-ga"),
        position_id: facilities.id,
        product_id: null,
        program_area_id: null,
        pool_id: ga.id,
        hours: 2080,
      },
    ],
    plan_boat_rates: [
      { ...v("rate-opti"), boat_class_id: "opti", maintenance_per_boat_hour_cents: 35 },
      { ...v("rate-420"), boat_class_id: "420", maintenance_per_boat_hour_cents: 60 },
      { ...v("rate-keelboat"), boat_class_id: "keelboat", maintenance_per_boat_hour_cents: 250 },
      {
        ...v("rate-rib"),
        boat_class_id: "rib",
        maintenance_per_boat_hour_cents: 150,
        fuel_per_hour_cents: 600,
      },
    ],
    plan_boat_provider_rates: [
      { ...v("day-rib"), provider_id: PROVIDER.charter, boat_class_id: "rib", per_day_cents: 30_000 },
    ],
    plan_labor_lines: [
      laborLine(instructor2.staff_level_id, {
        ...v("camp-prep"),
        name: "Camp head instructor prep",
        hours: 60,
        cost_center_type: "product",
        cost_center_id: camp.id,
      }),
      laborLine(instructor1.staff_level_id, {
        ...v("fleet-maintenance"),
        name: "Fleet maintenance labor",
        hours: 120,
        cost_center_type: "pool",
        cost_center_id: ga.id,
        account_id: A.boats,
      }),
    ],
    plan_budget_lines: [
      budgetLine({
        ...v("insurance"),
        name: "Insurance",
        amount_cents: 2_400_000,
        cost_center_type: "pool",
        cost_center_id: ga.id,
      }),
      budgetLine({
        ...v("clubhouse"),
        name: "Clubhouse fee",
        account_id: A.rent,
        amount_cents: 1_800_000,
        cost_center_type: "pool",
        cost_center_id: ga.id,
      }),
      budgetLine({
        ...v("gala"),
        name: "Fundraising gala",
        account_id: A.rent,
        cost_center_type: "fundraising",
        amount_cents: 300_000,
      }),
      budgetLine({
        ...v("rib-purchase"),
        name: "New RIB",
        account_id: A.equipment,
        cost_center_type: "pool",
        cost_center_id: ga.id,
        amount_cents: 2_500_000,
      }),
      budgetLine({
        ...v("depreciation"),
        name: "Fleet depreciation",
        account_id: A.depreciation,
        amount_cents: 600_000,
        cost_center_type: "product",
        cost_center_id: racing.id,
      }),
      budgetLine({
        ...v("scholarships"),
        name: "Camp scholarships",
        account_id: A.scholarships,
        amount_cents: 400_000,
        cost_center_type: "offering",
        cost_center_id: campWeeks[0]!.id,
      }),
    ],
    plan_pools: [admin, ga],
    plan_bonus_owners: [
      {
        ...v("owner-racing"),
        role_name: "Youth racing director",
        account_id: A.bonus,
      },
    ],
    plan_bonus_owner_products: [
      {
        ...v("owner-racing-product"),
        bonus_owner_id: "owner-racing",
        product_id: racing.id,
        bonus_rate: 0.05,
        shared_cost_rate: 0.25,
      },
    ],
  });
}

/** The realistic plan with equipment and scholarships out of MTDC. */
export function realisticExcluded(): PlanData {
  return excludeFromMtdc(realisticPlan(), A.equipment, A.scholarships);
}
