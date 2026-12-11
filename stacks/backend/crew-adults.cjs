// A Directus hook extension, mounted into Directus as-is: CommonJS, with no imports, since an
// extension's folder has no node_modules of its own.
//
// Someone on Crew with no date of birth counts as an adult, so their details show (docs/access.md). Only an admin
// puts someone on Crew without a date of birth on file that shows they're 18 or over: a Crew Writer who could would
// make a child an adult.

const ADULT_AGE_YEARS = 18;

/** A `DirectusError` by duck type, which Directus's error handler answers with its status. */
function invalid(reason) {
  const error = new Error(`Invalid payload. ${reason}`);
  error.name = "DirectusError";
  error.code = "INVALID_PAYLOAD";
  error.status = 400;
  error.extensions = { reason };
  return error;
}

/** A date of birth as `YYYY-MM-DD`, from Postgres's date or a string. */
function day(value) {
  if (value instanceof Date) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return typeof value === "string" ? value.slice(0, 10) : null;
}

function isAdult(dateOfBirth, now) {
  const birthday = day(dateOfBirth);
  if (birthday === null) return false;
  const adultFrom = new Date(now);
  adultFrom.setUTCFullYear(adultFrom.getUTCFullYear() - ADULT_AGE_YEARS);
  return birthday <= adultFrom.toISOString().slice(0, 10);
}

/**
 * Refuses a write that puts someone on Crew without an adult date of birth, unless an admin makes it. `birthdayOf`
 * reads a person's date of birth by id. A new person written with the row carries their own.
 */
async function checkCrewMember(payload, accountability, birthdayOf, now = new Date()) {
  if (!payload || !Object.prototype.hasOwnProperty.call(payload, "person_id")) return payload;
  if (!accountability || accountability.admin === true) return payload;
  const person = payload.person_id;
  if (person == null) return payload;
  const id = typeof person === "object" ? person.id : person;
  const dateOfBirth = id == null ? person.date_of_birth : await birthdayOf(id);
  if (!isAdult(dateOfBirth, now)) {
    throw invalid("Only someone whose date of birth on file shows they're 18 or over can be on Crew.");
  }
  return payload;
}

function register({ filter }, { database }) {
  for (const event of ["crew_members.items.create", "crew_members.items.update"]) {
    filter(event, (payload, _meta, context) => {
      // The request's own transaction, so a person written in the same request is read as it now stands.
      const knex = context.database ?? database;
      const birthdayOf = async (id) =>
        (await knex("people").select("date_of_birth").where("id", id).first())?.date_of_birth;
      return checkCrewMember(payload, context.accountability, birthdayOf);
    });
  }
}

module.exports = register;
module.exports.checkCrewMember = checkCrewMember;
