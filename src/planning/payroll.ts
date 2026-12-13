import type { Context, Entry } from "./context.ts";
import { count, money, percent, type Term } from "./explain.ts";
import type { PlanPayrollTax } from "./types.ts";
import { atRate, percentOf } from "./values.ts";

/** What a payroll tax charges on wages of `amount` cents behind `hours` paid hours. */
export function payrollTax(tax: PlanPayrollTax, amount: number, hours: number): number {
  return tax.wage_share != null ? amount * tax.wage_share : hours * (tax.hourly_cents ?? 0);
}

/** A payroll tax on `wages` cents, or on `hours` paid hours, as a step: "6.2% × $4,926.13 wages". */
export function payrollTaxTerm(
  tax: PlanPayrollTax,
  wages: number,
  hours: number,
  wagesLabel = "wages",
  of = "wages",
): Term {
  return tax.wage_share != null
    ? {
        key: `payroll_tax:${tax.id}`,
        formula: { times: [percent(tax.wage_share), money(wages, wagesLabel)] },
        how: percentOf(tax.wage_share, wages, of),
      }
    : {
        key: `payroll_tax:${tax.id}`,
        formula: { times: [count(Number(hours.toFixed(4)), "paid hours"), money(tax.hourly_cents ?? 0)] },
        how: atRate(Number(hours.toFixed(4)), "paid hours", tax.hourly_cents ?? 0),
      };
}

/**
 * Records each payroll tax on every wage so far, wherever the wage is: a share of wages, or an
 * amount for each paid hour.
 */
export function bookPayrollTax(ctx: Context): void {
  const taxes = ctx.payrollTaxes;
  if (taxes.length === 0) return;
  const wages = new Map<
    string,
    Pick<Entry, "cost_center_type" | "cost_center_id" | "function"> & { amount: number; hours: number }
  >();
  ctx.settle();
  for (const e of ctx.entries) {
    if (!e.wages) continue;
    const id = [e.cost_center_type, e.cost_center_id, e.function].join("|");
    const sum = wages.get(id) ?? { ...e, amount: 0, hours: 0 };
    sum.amount += e.amount;
    sum.hours += e.paid_hours;
    wages.set(id, sum);
  }
  if (wages.size === 0) return;
  const account = ctx.costAccount("payroll_tax");
  if (account === undefined) return;
  for (const w of wages.values()) {
    for (const tax of taxes) {
      ctx.book({
        cost_center_type: w.cost_center_type,
        cost_center_id: w.cost_center_id,
        account_id: account,
        function: w.function,
        line_key: `payroll_tax:${tax.id}`,
        line_name: tax.name,
        terms: [payrollTaxTerm(tax, w.amount, w.hours)],
      });
    }
  }
  ctx.settle();
}
