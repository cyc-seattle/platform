import * as pulumi from "@pulumi/pulumi";
import * as github from "@pulumi/github";
import { deployRunner } from "./deploy-runner.ts";
import { maintainers, platform, sailTeam } from "./github.ts";
import { stateBackends } from "./state.ts";
import { allowEnvironment, provider, subjectPrefix } from "./workload-identity.ts";

// The GitHub environments a deploy job runs in, and the identity each one assumes (#215). An
// environment's name is the last part of the token's subject, so the WIF binding and the environment
// together decide who can deploy where. Each deploys only from `main`, so a branch can't run a
// changed workflow with an environment's credentials (#280).

interface Environment {
  name: string;
  /** A maintainer must approve before the job starts. */
  approval: boolean;
}

// Each binds by the repository's immutable OIDC subject, its numeric ID.
const repositories: {
  name: string;
  resource: github.Repository;
  prefix: pulumi.Input<string>;
  environments: Environment[];
}[] = [
  {
    name: "platform",
    resource: platform,
    prefix: subjectPrefix("platform", platform.repoId),
    environments: [
      { name: "prod-preview", approval: false },
      // Holds the databases, so a deploy that deletes or replaces something waits for a maintainer.
      { name: "prod", approval: true },
      // For a deploy whose preview does neither (scripts/preview-approval.ts).
      { name: "prod-auto", approval: false },
    ],
  },
  {
    name: "sail-team",
    resource: sailTeam,
    prefix: subjectPrefix("sail-team", sailTeam.repoId),
    // A maintainer already reviewed the merge that starts the deploy.
    environments: [
      { name: "prod-preview", approval: false },
      { name: "prod", approval: false },
    ],
  },
];

for (const { name: repo, resource, prefix, environments } of repositories) {
  for (const env of environments) {
    const environment = new github.RepositoryEnvironment(`${repo}-${env.name}`, {
      repository: resource.name,
      environment: env.name,
      deploymentBranchPolicy: { protectedBranches: false, customBranchPolicies: true },
      reviewers: env.approval ? [{ teams: [maintainers.id.apply(Number)] }] : undefined,
      // One maintainer, so they approve their own deploy.
      preventSelfReview: false,
      // Admins could otherwise skip the branch rule and the approval.
      canAdminsBypass: false,
    });

    new github.RepositoryEnvironmentDeploymentPolicy(
      `${repo}-${env.name}-main`,
      { repository: resource.name, environment: environment.environment, branchPattern: "main" },
      { parent: environment },
    );

    const variables = {
      GCP_WORKLOAD_IDENTITY_PROVIDER: provider.name,
      GCP_SERVICE_ACCOUNT: deployRunner.email,
      PULUMI_BACKEND_URL: stateBackends.prod.url,
    };
    for (const [variableName, value] of Object.entries(variables)) {
      new github.ActionsEnvironmentVariable(
        `${repo}-${env.name}-${variableName.toLowerCase().replace(/_/g, "-")}`,
        { repository: resource.name, environment: environment.environment, variableName, value },
        { parent: environment },
      );
    }

    // The environments share deploy-runner, so a binding per (repo, environment) pair.
    allowEnvironment(deployRunner, "deploy-runner", repo, prefix, env.name);
  }
}
