import path from "node:path";
import { inputsTag } from "../../src/app/cluster.ts";

/** What the sync images are built from: the Dockerfile, and what `.dockerignore` lets in. */
export const syncImageInputs = [
  "Dockerfile",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "generated/authentik/package.json",
  "src/model",
  "src/syncs/runtime",
  "src/syncs/clubspot",
  "src/syncs/gsuite",
  "src/syncs/calendar-import",
];

export const syncImageTag = inputsTag(path.join(import.meta.dirname, "../.."), syncImageInputs);
