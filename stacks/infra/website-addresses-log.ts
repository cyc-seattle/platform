/**
 * The error `stacks/backend/website-addresses.cjs` logs when known addresses are broken, as a regular expression Cloud
 * Logging and JavaScript both read. Apart from the alert, so a test can match it to the hook.
 */
export const addressFailure = "ERROR: website-addresses: [0-9]+ of [0-9]+ are broken: ";
