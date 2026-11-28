import { fileURLToPath } from "node:url";
import { Command, Option } from "@commander-js/extra-typings";
import { LoggingOption, VerboseOption } from "@cyc-seattle/commodore";
import winston from "winston";
import { DirectusClient } from "../runtime/index.ts";
import { importCalendars } from "./run.ts";

const program = new Command("calendar-import")
  .description("Imports each calendar's iCal feed into its events in the CRM's Directus instance")
  .addOption(new LoggingOption())
  .addOption(new VerboseOption("info"))
  .addOption(
    new Option("--directus-url <url>", "The base URL of the CRM's Directus instance")
      .env("DIRECTUS_URL")
      .makeOptionMandatory(),
  )
  .addOption(
    new Option(
      "--directus-token <token>",
      "A Directus static token for the sync's machine user (prefer DIRECTUS_TOKEN)",
    )
      .env("DIRECTUS_TOKEN")
      .makeOptionMandatory(),
  )
  .option("--calendar <id>", "Import only this calendar")
  .option("--dry-run", "Log the writes the import would make, without making them")
  .hook("preAction", (command) => {
    const opts = command.opts();
    winston.configure({
      level: opts.verbose ?? "info",
      format: opts.logging,
      transports: new winston.transports.Stream({ stream: process.stderr }),
    });
  })
  .action(async (options) => {
    const result = await importCalendars({
      directus: new DirectusClient(options.directusUrl, options.directusToken, options.dryRun ?? false),
      now: new Date(),
      ...(options.calendar !== undefined && { calendarId: options.calendar }),
    });
    winston.info("Calendar import finished", result);
    if (result.failed.length > 0) process.exitCode = 1;
  });

// Guards the CLI run, so a test can import this module without commander parsing the runner's argv.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await program.parseAsync();
  } catch (error) {
    winston.error("Unhandled error", {
      error: error instanceof Error ? { message: error.message, stack: error.stack } : error,
    });
    process.exitCode = 1;
  }
}
