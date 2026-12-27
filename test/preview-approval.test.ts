import { describe, expect, it } from "vitest";
import { approvalReasons } from "../scripts/preview-approval.ts";

/** A preview as `pulumi preview` prints it in Actions, with no color. */
const preview = (resources: string[], summary: string[]) =>
  [
    "Previewing update (prod):",
    "@ previewing update....",
    ...resources,
    "    pulumi:pulumi:Stack backend-prod  1 warning",
    "Diagnostics:",
    "  pulumi:pulumi:Stack (backend-prod):",
    "    warning: Undefined value (syncTokens) will not show as a stack output.",
    "",
    "Resources:",
    ...summary,
    "    7 changes. 1099 unchanged",
    "",
    "error: no changes were expected for preview but changes were proposed",
  ].join("\n");

const release = [
  " ++ kubernetes:core/v1:ConfigMap directus-frozen-plans create replacement [diff: ~data]",
  " +- kubernetes:core/v1:ConfigMap directus-frozen-plans replace [diff: ~data]; ",
  " ~  kubernetes:apps/v1:Deployment directus update [diff: ~spec]",
  " +- command:local:Command directus-ready replace [diff: ~triggers]",
  " -- command:local:Command directus-ready delete original [diff: ~triggers]",
];

describe("a preview needs no approval", () => {
  it("when it only creates and updates", () => {
    const lines = [" +  gcp:dns:RecordSet www create ", " ~  gcp:dns:RecordSet apex update [diff: ~rrdatas]"];
    expect(approvalReasons(preview(lines, ["    + 1 to create", "    ~ 1 to update"]))).toEqual([]);
  });

  it("when it replaces only what every release replaces", () => {
    expect(approvalReasons(preview(release, ["    ~ 1 to update", "    +-2 to replace"]))).toEqual([]);
  });

  it("when it only forgets an image, which stays in the registry", () => {
    const lines = [...release, " -  docker-build:index:Image gsuite-sync delete[retain] "];
    expect(approvalReasons(preview(lines, ["    - 1 to delete", "    +-2 to replace"]))).toEqual([]);
  });
});

describe("a preview needs approval", () => {
  it("when it deletes a resource", () => {
    const lines = [" -  gcp:certificatemanager:Certificate prod-mail delete "];
    expect(approvalReasons(preview(lines, ["    - 1 to delete"]))).toEqual([
      "deletes gcp:certificatemanager:Certificate prod-mail",
    ]);
  });

  it("when it replaces another resource, such as Directus's migrations", () => {
    const lines = [...release, " +- kubernetes:core/v1:ConfigMap directus-migrations replace [diff: ~data]"];
    expect(approvalReasons(preview(lines, ["    +-3 to replace"]))).toEqual([
      "replaces kubernetes:core/v1:ConfigMap directus-migrations",
    ]);
  });

  it("when the summary counts more than the lines list", () => {
    expect(approvalReasons(preview(release, ["    +-3 to replace", "    - 1 to delete"]))).toEqual([
      "has 3 to replace, and lists 2",
      "has 1 to delete, and lists 0",
    ]);
  });

  it("when the summary has an operation it doesn't know", () => {
    expect(approvalReasons(preview([], ["    >-1 to discard"]))).toEqual(["has 1 to discard, and lists 0"]);
  });

  it("when there's no summary", () => {
    expect(approvalReasons("")).toEqual(["has no summary"]);
  });
});
