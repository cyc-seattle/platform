// Compares the external domain's Cloud DNS zone with the name servers the domain is delegated to,
// for every name the zone declares and the common ones it might lack. Run before switching name
// servers (docs/manual-setup.md); it exits 1 on any difference but a record only the zone has.
import childProcess from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { externalRecords } from "../stacks/infra/external-records.ts";
import { PROBE_NAMES, compare, isAddition, resolverFor } from "./dns-diff.ts";

const stackConfig = path.resolve(import.meta.dirname, "../stacks/infra/Pulumi.prod.yaml");
const { config } = yaml.load(fs.readFileSync(stackConfig, "utf8")) as { config: Record<string, unknown> };
const domain = config["infra:externalDomain"] as string;

// The infra stack's output, which the registrar delegation uses too. Reading it needs mise's backend.
const nameServers = childProcess.execFileSync(
  "pulumi",
  ["stack", "output", "nameServers", "--json", "--stack", "prod", "--cwd", path.dirname(stackConfig)],
  { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
);
const zoneServers = (JSON.parse(nameServers) as { external: string[] }).external;
const delegatedServers = await dns.resolveNs(domain);

console.log(`Zone:      ${zoneServers.join(", ")}`);
console.log(`Delegated: ${delegatedServers.join(", ")}`);

const names = [...externalRecords.map((r) => r.name), ...PROBE_NAMES];
const differences = await compare(domain, names, await resolverFor(zoneServers), await resolverFor(delegatedServers));

const additions = differences.filter(isAddition);
const losses = differences.filter((d) => !isAddition(d));

for (const d of additions) {
  console.log(`\n${d.name || "@"} ${d.type}, only in the zone: ${JSON.stringify(d.zone)}`);
}
for (const d of losses) {
  console.log(`\n${d.name || "@"} ${d.type}`);
  console.log(`  zone:      ${JSON.stringify(d.zone)}`);
  console.log(`  delegated: ${JSON.stringify(d.delegated)}`);
}
if (losses.length > 0) {
  console.error(`\n${losses.length} difference(s) the switch would lose or change.`);
  process.exit(1);
}
console.log(`\nNo differences across ${new Set(names).size} names that the switch would lose or change.`);
