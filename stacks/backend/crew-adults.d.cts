/** `payload`, or throws if a non-admin puts someone on Crew without a date of birth showing they're 18 or over. */
export function checkCrewMember<T extends Record<string, unknown>>(
  payload: T,
  accountability: { admin?: boolean } | null,
  birthdayOf: (id: string) => Promise<unknown>,
  now?: Date,
): Promise<T>;
