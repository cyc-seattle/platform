/**
 * The errors `stacks/backend/website-publish.cjs` logs when a publish fails, is stuck, or can't start, as a regular
 * expression Cloud Logging and JavaScript both read. Apart from the alert, so a test can match it to the hook.
 */
export const publishFailure = "ERROR: website-publish: (couldn't start|the website's publish) ";
