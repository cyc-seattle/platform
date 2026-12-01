import * as pulumi from "@pulumi/pulumi";

interface HostingLoggingInputs {
  project: string;
  site: string;
}

// The gcp provider has no field for Hosting's Cloud Logging integration, so this sets it through
// Firebase's API, as deploy-runner, which holds roles/firebasehosting.admin.
async function setCloudLogging({ project, site }: HostingLoggingInputs, enabled: boolean): Promise<void> {
  const { GoogleAuth } = await import("google-auth-library");
  const client = await new GoogleAuth({ scopes: "https://www.googleapis.com/auth/cloud-platform" }).getClient();
  await client.request({
    url: `https://firebasehosting.googleapis.com/v1beta1/projects/${project}/sites/${site}/config`,
    method: "PATCH",
    params: { updateMask: "cloudLoggingEnabled" },
    data: { cloudLoggingEnabled: enabled },
  });
}

export const hostingLoggingProvider: pulumi.dynamic.ResourceProvider = {
  async create(inputs: HostingLoggingInputs) {
    await setCloudLogging(inputs, true);
    return { id: `${inputs.project}/${inputs.site}`, outs: inputs };
  },
  async update(_id: string, _olds: HostingLoggingInputs, news: HostingLoggingInputs) {
    await setCloudLogging(news, true);
    return { outs: news };
  },
  async delete(_id: string, olds: HostingLoggingInputs) {
    await setCloudLogging(olds, false);
  },
};

/** Writes a Hosting site's requests to Cloud Logging, as Firebase's Cloud Logging integration does. */
export class HostingCloudLogging extends pulumi.dynamic.Resource {
  constructor(
    name: string,
    args: { project: pulumi.Input<string>; site: pulumi.Input<string> },
    opts?: pulumi.CustomResourceOptions,
  ) {
    super(hostingLoggingProvider, name, { ...args }, opts);
  }
}
