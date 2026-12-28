/**
 * The error `stacks/backend/website-addresses.cjs` logs when known addresses are broken, as a regular expression Cloud
 * Logging and JavaScript both read. Apart from the alert, so a test can match it to the hook.
 */
export const addressFailure = "ERROR: website-addresses: [0-9]+ of [0-9]+ are broken: ";

/**
 * The name our own checks of the public website give: `website-addresses.cjs`, and csc-website's after each deploy. They
 * have their own alerts, so what they're refused doesn't count as the website answering errors.
 */
export const checkBot = "cyc-website-check-bot";
