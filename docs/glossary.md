---
tags: [planning]
---

## Planning: glossary

The names the planning engine, its schema, Sail Team and these docs use for a plan's money, people and boats. Each
concept has one name, used everywhere. The standard column cites where a name comes from, and says "ours" where no
standard has one. The maintainer settled them in
[cyc-seattle/platform#478](https://github.com/cyc-seattle/platform/issues/478).

The standards are the federal grant rules,
[2 CFR 200](https://www.ecfr.gov/current/title-2/subtitle-A/chapter-II/part-200); nonprofit GAAP, ASC 958, with ASC
230 and 606; and the IRS's [Form 990](https://www.irs.gov/forms-pubs/about-form-990).

### Money in

| Term                     | Definition                                                                                                                                                                                                                                                                | Standard                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Revenue                  | Money earned or received in the year. It's grouped by source, never by function: by its account's Form 990 line's top line, compared exactly. Part VIII line 1 is contributions and grants, line 2 program service revenue, and every other Part VIII line other revenue. | ASC 958-225; Form 990 Part VIII |
| Contributions and grants | Donations and grants.                                                                                                                                                                                                                                                     | Form 990 Part VIII line 1       |
| Program service revenue  | Fees for programs: each offering's fee × its enrollment.                                                                                                                                                                                                                  | Form 990 Part VIII line 2       |
| Other revenue            | Revenue from anything but programs, contributions and grants, such as merchandise, storage and charters. Merchandise sales are net of cost of goods sold.                                                                                                                 | Form 990 Part VIII lines 6–11   |
| Fee                      | What a participant pays for a program's offering.                                                                                                                                                                                                                         | common usage                    |
| Price                    | What merchandise sells for. `price_cents` holds a fee or a price.                                                                                                                                                                                                         | common usage                    |
| Charge on revenue        | A rate × an offering's revenue, such as card fees, scholarships or B&O tax (`plan_revenue_charges`).                                                                                                                                                                      | ours                            |

### Money out

| Term                      | Definition                                                                                                                                                                                                                                                                                                                                         | Standard                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Expense                   | Money spent in the year.                                                                                                                                                                                                                                                                                                                           | ASC 958-225                                  |
| Natural classification    | What an expense is, such as wages, insurance or fuel: its account.                                                                                                                                                                                                                                                                                 | ASC 958-720-45; Form 990 Part IX lines       |
| Function                  | Why an expense is spent: program services, management and general, or fundraising. Only expenses have one.                                                                                                                                                                                                                                         | ASC 958-720-45; Form 990 Part IX columns B–D |
| Program services          | Expenses of running programs, program admin included.                                                                                                                                                                                                                                                                                              | ASC 958-720-45                               |
| Management and general    | Expenses of running the organization as a whole, such as accounting and the board.                                                                                                                                                                                                                                                                 | ASC 958-720-45                               |
| Fundraising               | Expenses of raising contributions and grants.                                                                                                                                                                                                                                                                                                      | ASC 958-720-45                               |
| Program admin             | Running programs, apart from coaching: an indirect cost pool whose function is program services.                                                                                                                                                                                                                                                   | ASC 958-720-45                               |
| Cost of goods sold (COGS) | What the club paid for things it resold. It's netted from merchandise sales, not counted as an expense.                                                                                                                                                                                                                                            | Form 990 Part VIII line 10b                  |
| Capital purchase          | Something lasting the club buys, such as a powerboat (`plan_capital_items`).                                                                                                                                                                                                                                                                       | ASC 360                                      |
| Payroll tax               | Employer taxes on wages and hours.                                                                                                                                                                                                                                                                                                                 | 2 CFR 200.431 (fringe benefits)              |
| Bonus                     | A bonus owner's share of its programs' bonus bases, each at its bonus rate.                                                                                                                                                                                                                                                                        | 2 CFR 200.430(f) (incentive pay)             |
| Bonus rate                | The share of a program's bonus base its bonus owner earns, set for each owner and program (`plan_bonus_owner_products`).                                                                                                                                                                                                                           | ours                                         |
| Bonus base                | What a bonus is a share of, for each program: revenue − direct costs, not counting the bonus or scholarships, − shared costs.                                                                                                                                                                                                                      | ours                                         |
| Shared cost rate          | A set charge on a program's MTDC, set for each bonus owner and program (`plan_bonus_owner_products`), that its bonus base takes in place of its indirect costs, so another program's year never changes the bonus. Its shared costs are the rate × its MTDC before the bonus. They're only in a bonus base: the books allocate the indirect costs. | ours                                         |
| Scholarship               | Financial aid the club funds, as a charge on revenue, on an account linked to Form 990 Part IX line 2. The club's books treat it as an expense, not as less program service revenue ([cyc-seattle/platform#484](https://github.com/cyc-seattle/platform/issues/484)). A bonus's base leaves it out.                                                | Form 990 Part IX line 2; ASC 606             |
| Program buffer            | A contingency: a rate × revenue, as a charge on revenue.                                                                                                                                                                                                                                                                                           | 2 CFR 200.433                                |

### Cost behavior

| Term           | Definition                                                                                       | Standard                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Fixed costs    | Costs that are the same at any enrollment, such as insurance and the amounts a planner enters.   | cost accounting                                                                                    |
| Step costs     | Costs that stay flat over a range of enrollment, then step up, such as staff and boats by ratio. | cost accounting ([AccountingTools](https://accountingtools.com/articles/what-is-a-step-cost.html)) |
| Variable costs | Costs that change with each participant, such as charges on revenue and COGS.                    | cost accounting                                                                                    |

### Cost pools and allocation

| Term                               | Definition                                                                                                                                                                                                                                                                            | Standard                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Cost center                        | What a cost is charged to: an offering, a program, a program area, an indirect cost pool or the organization (`cost_center_type`).                                                                                                                                                    | managerial accounting; 2 CFR 200.1 "cost objective"  |
| Direct costs                       | Every cost charged to an offering, with its share of program costs and program area costs.                                                                                                                                                                                            | 2 CFR 200.413                                        |
| Program cost                       | A direct cost charged to a program. It's split among the program's offerings by their MTDC.                                                                                                                                                                                           | ours                                                 |
| Program area cost                  | A direct cost charged to a program area. It's split among the program area's offerings by their MTDC.                                                                                                                                                                                 | ours                                                 |
| Excluded direct costs              | Direct costs left out of MTDC, such as rent, equipment, scholarships, taxes, charters and the program buffer. Whether a cost is excluded is set on its account (`included_in_mtdc`). Charters are left out by their cost type until the treasurer gives them an account of their own. | 2 CFR 200.1                                          |
| MTDC (modified total direct costs) | Direct costs − excluded direct costs, bonuses included. The base indirect costs are allocated by.                                                                                                                                                                                     | 2 CFR 200.1; 200.430(f)                              |
| Indirect cost pool                 | A group of indirect costs, such as Management and general or program admin (`plan_pools`). Every line in it takes its function.                                                                                                                                                       | 2 CFR 200 Appendix IV                                |
| Indirect costs                     | The costs in every indirect cost pool. They're allocated to the program offerings by their share of MTDC, each line named for the pooled line and shown under its pool. A product that isn't a program takes none.                                                                    | 2 CFR 200.414                                        |
| Indirect cost rate                 | Indirect costs ÷ every program offering's MTDC. The engine works it out for the year; no one sets it.                                                                                                                                                                                 | 2 CFR 200 Appendix IV (simplified allocation method) |
| Allocated                          | Indirect costs the program offerings take: all of them, unless no program has MTDC.                                                                                                                                                                                                   | 2 CFR 200 Appendix IV                                |
| Unallocated                        | Indirect costs left on the organization, which happens only when no program has MTDC.                                                                                                                                                                                                 | 2 CFR 200 Appendix IV                                |

### Results

| Term         | Definition                                                                             | Standard                             |
| ------------ | -------------------------------------------------------------------------------------- | ------------------------------------ |
| Gross margin | Revenue − direct costs.                                                                | common usage, for a service business |
| Net          | Revenue − direct costs − indirect costs, for an offering, a program or a program area. | ours                                 |
| Break even   | The fewest enrollments at which an offering's net is zero or more.                     | common usage (break-even point)      |

### Statements and net assets

| Term                                  | Definition                                                                                                                                                                     | Standard                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| Net assets                            | What the organization owns − what it owes.                                                                                                                                     | ASC 958-210                      |
| Net assets without donor restrictions | Net assets the board can spend on anything.                                                                                                                                    | ASC 958-210                      |
| Net assets with donor restrictions    | Net assets a donor limited to a purpose or a time. Plans don't model them yet, so reports say "No gifts with donor restrictions are planned."                                  | ASC 958-210                      |
| Released from restrictions            | A restricted gift moved to without donor restrictions once it's spent as the donor asked.                                                                                      | ASC 958-205-45                   |
| Change in net assets                  | Revenue − expenses for the year. The organization's result.                                                                                                                    | ASC 958-225                      |
| Net change in cash                    | Change in net assets − capital purchases. It assumes cash moves in the year it's earned or spent, with no loans or depreciation.                                               | ASC 230                          |
| Statement of activities               | Revenue by source, expenses by function, and the change in net assets.                                                                                                         | ASC 958-225                      |
| Statement of functional expenses      | Expenses by natural classification and by function, in one table.                                                                                                              | ASC 958-720-45; Form 990 Part IX |
| Statement of cash flows               | Cash in and out, from operating, investing and financing activities.                                                                                                           | ASC 230                          |
| Statement of financial position       | What the organization owns and owes on a day, and its net assets.                                                                                                              | ASC 958-210; Form 990 Part X     |
| Form 990 line                         | A line of Form 990 Part VIII, IX or X that an account is reported on (`form_990_lines`). A lettered line, such as 1e, links to the line it's part of, its top line, such as 1. | Form 990 Parts VIII–X            |

### Plan structure

| Term            | Definition                                                                                             | Standard          |
| --------------- | ------------------------------------------------------------------------------------------------------ | ----------------- |
| Financial Plan  | The organization's plan for one fiscal year: an Operations Plan and Program Plans (`financial_plans`). | ours              |
| Plan            | One part of a Financial Plan (`plans`).                                                                | ours              |
| Operations Plan | The plan for indirect cost pools, charges on revenue, and products in no program area.                 | ours              |
| Program Plan    | The plan for one program area's offerings.                                                             | ours              |
| Program area    | One program service, such as Summer (`program_areas`). Never shortened to "area".                      | Form 990 Part III |
| Product         | Something the club sells, such as a program, merchandise, storage or charters (`products`).            | ours              |
| Program         | A product of kind `program`, such as J-Pod.                                                            | ours              |
| Offering        | A product sold in one session or term, with its fee or price, target enrollment and capacity.          | ours              |
| Term            | A part of the plan's year, such as Spring, or the whole year.                                          | ours              |
| Activity        | One dated, timed practice, regatta day or travel day.                                                  | ours              |
| Activity block  | Activities on one day that share staff and boats (`plan_activity_blocks`). Never shortened to "block". | ours              |

### People and enrollment

| Term               | Definition                                                                                        | Standard     |
| ------------------ | ------------------------------------------------------------------------------------------------- | ------------ |
| Participant        | A person who takes part.                                                                          | common usage |
| Sailor             | A participant in a sailing activity, as in sailor-days and sailor-hours.                          | ours         |
| Registration       | One participant signed up for one offering, confirmed or waitlisted: Clubspot's record.           | common usage |
| Enrollment         | An offering's count of confirmed registrations.                                                   | common usage |
| Target enrollment  | The enrollment an offering is planned for.                                                        | ours         |
| Capacity           | The most enrollments an offering takes (`capacity`).                                              | ours         |
| Allocated capacity | The most participants an offering's allocated staff and boats can support (`allocated_capacity`). | ours         |

An explanation names the planning figure it uses: "$420 × 27 target enrollment", not "27 sailors".

### Staff and boats

| Term                        | Definition                                                                                     | Standard     |
| --------------------------- | ---------------------------------------------------------------------------------------------- | ------------ |
| Staff                       | Anyone paid to run programs.                                                                   | common usage |
| Role                        | What a staff member does, such as coach or instructor.                                         | ours         |
| Level                       | A grade within a role, such as junior or senior.                                               | ours         |
| Staff level                 | A role at a level, such as Senior Instructor, with its hourly rate (`staff_levels`).           | ours         |
| Salaried position           | Staff paid a salary, not by the hour (`plan_salaried_positions`).                              | ours         |
| Sailboat                    | A boat with sailor seats.                                                                      | common usage |
| Powerboat                   | A boat with no sailor seats. Cost type `ribs` means powerboats.                                | common usage |
| RIB                         | One class of powerboat.                                                                        | common usage |
| Coach boat                  | A powerboat allocated to coaching sailors.                                                     | ours         |
| Support boat                | A powerboat allocated to support, such as at a regatta.                                        | ours         |
| Powerboat-to-sailboat ratio | The checks' rule: every powerboat on an activity block counts, whatever its class or function. | ours         |

### Not these

| Don't say                                                   | Say                                                            |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| shared costs, overhead (meaning the pooled costs)           | indirect costs                                                 |
| indirect cost rate (in a bonus base)                        | shared cost rate                                               |
| Operating net, Fundraising net                              | change in net assets (revenue by source, expenses by function) |
| G&A, general and administrative                             | Management and general                                         |
| Gross, net before indirect costs                            | gross margin                                                   |
| Total, left after capital (the Year table)                  | net change in cash                                             |
| recovered, under-recovered, over-recovered (indirect costs) | allocated, unallocated                                         |
| profit center, cost objective                               | cost center                                                    |
| fundraising revenue                                         | contributions and grants                                       |
| Non-program, Sold outside programs (revenue)                | other revenue                                                  |
| price (of a program's offering)                             | fee                                                            |
| direct costs (meaning the rate's base)                      | MTDC                                                           |
| `in_mtdc` on a line                                         | excluded direct costs, set on the account                      |
| area, area costs                                            | program area, program area cost                                |
| block                                                       | activity block                                                 |
| G&A share: Insurance                                        | Insurance, under its pool's heading                            |
| Max, max sailors, max enrollment                            | capacity                                                       |
| seats on its boats, room, allocation holds                  | allocated capacity                                             |
| 27 sailors (in an explanation)                              | 27 target enrollment, or a capacity of 27                      |
| coaches, instructors (for everyone paid)                    | staff                                                          |
| coach boat (in ratios and warnings)                         | powerboat                                                      |
| worked out                                                  | calculated                                                     |
