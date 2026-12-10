import type { Context } from "./context.ts";
import { enteredTerm, type CostCenterBooker } from "./lines.ts";
import type { CapitalRank, OrganizationTotals, PlanCapitalItem } from "./types.ts";

const byRank = (a: PlanCapitalItem, b: PlanCapitalItem) => a.sort - b.sort || a.name.localeCompare(b.name);

/** The capital items on an asset account, most needed first. The rest are left out, with a warning. */
function rankedItems(ctx: Context): PlanCapitalItem[] {
  return (ctx.data.plan_capital_items ?? [])
    .filter((item) => {
      if (ctx.accountType(item.account_id) === "asset") return true;
      ctx.warn("capital_not_asset", `${item.name} isn't on an asset account. It's left out.`, item.id);
      return false;
    })
    .sort(byRank);
}

/** Records each planned purchase as capital on the organization, which pays for all capital. */
export function bookCapitalItems(ctx: Context, booker: CostCenterBooker): void {
  for (const item of rankedItems(ctx)) {
    booker.add({
      cost_center_type: "org",
      cost_center_id: null,
      account_id: item.account_id,
      function: ctx.functionFor(item.account_id, null, "org"),
      line_key: `capital:${item.id}`,
      line_name: item.name,
      terms: [enteredTerm(`capital:${item.id}`, item.amount_cents, "entered as a capital purchase")],
    });
  }
}

/** The capital purchases in rank order, each with the running total and whether the year's change in net assets covers it. */
export function rankCapital(ctx: Context, organization: OrganizationTotals): CapitalRank[] {
  const available = organization.change_in_net_assets_cents;
  let running = 0;
  return rankedItems(ctx).map((item, i) => {
    running += item.amount_cents;
    return {
      rank: i + 1,
      item_id: item.id,
      name: item.name,
      account_id: item.account_id,
      amount_cents: item.amount_cents,
      running_cents: running,
      funded: running <= available,
    };
  });
}
