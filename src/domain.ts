/**
 * Mirrors of the contract's enums (BallersVault_Contract/soroban/crates/ballers-vault/src/types.rs).
 * The numeric values are the on-chain discriminants and must stay in sync.
 */

export const CATEGORIES = [
  "equipment",
  "training",
  "travel",
  "trial",
  "medical",
  "education",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const FUND_STATUSES = ["open", "closed", "cancelled"] as const;
export const REQUEST_STATUSES = [
  "awaiting_invoice",
  "awaiting_approval",
  "approved",
  "disputed",
  "released",
  "rejected",
  "cancelled",
] as const;
export const MILESTONE_KINDS = [
  "training_block",
  "tournament",
  "professional_trial",
  "scouting_assessment",
] as const;
export const MILESTONE_STATUSES = ["pending", "verified", "rejected"] as const;
export const ROLE_NAMES = { 1: "academy", 2: "supplier", 3: "verifier" } as const;

export type ChainRole = "academy" | "supplier" | "verifier";
export type UserRole = ChainRole | "admin" | "sponsor";

function nameOf<T extends readonly string[]>(list: T, n: number, what: string): T[number] {
  const v = list[n];
  if (v === undefined) throw new Error(`unknown ${what} ${n}`);
  return v;
}

export const categoryName = (n: number) => nameOf(CATEGORIES, n, "category");
export const fundStatusName = (n: number) => nameOf(FUND_STATUSES, n, "fund status");
export const requestStatusName = (n: number) => nameOf(REQUEST_STATUSES, n, "request status");
export const milestoneKindName = (n: number) => nameOf(MILESTONE_KINDS, n, "milestone kind");
export const milestoneStatusName = (n: number) => nameOf(MILESTONE_STATUSES, n, "milestone status");

export function categoriesFromMask(mask: number): Category[] {
  return CATEGORIES.filter((_, i) => (mask & (1 << i)) !== 0);
}

/** Whole years between `dob` and `on`. */
export function ageOn(dob: Date, on: Date = new Date()): number {
  let age = on.getUTCFullYear() - dob.getUTCFullYear();
  const m = on.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < dob.getUTCDate())) age -= 1;
  return age;
}

/**
 * Public age band. Minors get a coarse band only, never an exact age or birth date.
 */
export function ageBand(age: number): string {
  if (age < 13) return "U13";
  if (age < 15) return "U15";
  if (age < 17) return "U17";
  if (age < 18) return "U18";
  if (age < 21) return "U21";
  return "Senior";
}

/** "Chinedu Okafor" -> "Chinedu O." Used for every minor's public name. */
export function minorPublicName(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  const first = parts[0] ?? "Player";
  const last = parts.length > 1 ? parts[parts.length - 1] : undefined;
  return last === undefined ? first : `${first} ${last.charAt(0).toUpperCase()}.`;
}
