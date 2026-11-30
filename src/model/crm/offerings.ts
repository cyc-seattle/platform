/**
 * Row shapes for the catalog's `offerings` (`schemas/core.yaml`) and the CRM's `registrations`
 * (`schemas/crm.yaml`). Staff make offerings and link each to its Clubspot class. clubspot-sync makes the
 * registrations from the Clubspot mirrors, and keeps each offering's confirmed count.
 */

/**
 * What CSC sells: one product in one session, linked to a Clubspot class in its session's Clubspot session. Its dates
 * and Clubspot session are its session's, read through `session_id` (cyc-seattle/platform#430).
 */
export interface OfferingRow {
  id: string;
  product_id: string;
  starts_on: string | null;
  ends_on: string | null;
  capacity: number | null;
  price_cents: number | null;
  /** Null until staff link it to its Clubspot class. */
  clubspot_class_id: string | null;
  /** Null until staff link its session to a Clubspot session. */
  clubspot_session_id: string | null;
  confirmed_count: number;
  archived_at: string | null;
}

/** One person registered in one offering, from one Clubspot registration entry. */
export interface CrmRegistrationRow {
  id: string;
  person_id: string;
  offering_id: string;
  status: "confirmed" | "waitlist" | "cancelled";
  clubspot_entry_id: string;
}
