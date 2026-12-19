/**
 * Decodes ballers-vault contract events (JSON ScVal form) into typed records.
 *
 * Wire contract: BallersVault_Contract/soroban/crates/ballers-vault/src/events.rs. Topics are
 * ["bv", <name>, ...#[topic] fields]; the remaining fields arrive as a map in `valueJson`.
 */
import {
  scAddress,
  scBigInt,
  scBool,
  scBytes,
  scField,
  scMap,
  scOptionalField,
  scSymbol,
  scTag,
  scU32,
  type ScValJson,
} from "./scval.ts";

export interface RawEvent {
  readonly id: string;
  readonly ledger: number;
  readonly ledgerClosedAt: string;
  readonly txHash: string;
  readonly contractId: string;
  readonly inSuccessfulContractCall?: boolean;
  readonly topicJson: readonly ScValJson[];
  readonly valueJson: ScValJson;
}

export type VaultEvent =
  | {
      kind: "init";
      admin: string;
      token: string;
      verifierThreshold: number;
      disputeWindowSecs: bigint;
    }
  | { kind: "config"; verifierThreshold: number; disputeWindowSecs: bigint }
  | { kind: "paused"; paused: boolean }
  | { kind: "admin"; admin: string }
  | {
      kind: "role_set";
      account: string;
      role: number;
      categories: number;
      active: boolean;
      metadataHash: string;
    }
  | { kind: "player"; playerId: bigint; academy: string; profileHash: string; isMinor: boolean }
  | { kind: "player_ok"; playerId: bigint; verifier: string; hasConsent: boolean }
  | {
      kind: "fund";
      fundId: bigint;
      playerId: bigint;
      academy: string;
      category: number;
      target: bigint;
      metadataHash: string;
    }
  | { kind: "fund_status"; fundId: bigint; status: number }
  | { kind: "contribute"; fundId: bigint; sponsor: string; amount: bigint; fundRaised: bigint }
  | {
      kind: "request";
      requestId: bigint;
      fundId: bigint;
      academy: string;
      supplier: string;
      amount: bigint;
      units: number;
      detailsHash: string;
    }
  | { kind: "invoice"; requestId: bigint; supplier: string; invoiceHash: string }
  | { kind: "approve"; requestId: bigint; verifier: string; approvals: number }
  | {
      kind: "request_status";
      requestId: bigint;
      status: number;
      releasableAt: bigint;
      actor: string;
      reasonHash: string | null;
    }
  | { kind: "dispute"; disputeId: bigint; requestId: bigint; openedBy: string; reasonHash: string }
  | {
      kind: "dispute_resolved";
      disputeId: bigint;
      requestId: bigint;
      upheld: boolean;
      resolutionHash: string;
    }
  | {
      kind: "released";
      requestId: bigint;
      fundId: bigint;
      supplier: string;
      amount: bigint;
      invoiceHash: string;
    }
  | { kind: "refund"; fundId: bigint; sponsor: string; amount: bigint }
  | {
      kind: "milestone";
      milestoneId: bigint;
      playerId: bigint;
      academy: string;
      milestoneKind: number;
      evidenceHash: string;
    }
  | {
      kind: "milestone_decided";
      milestoneId: bigint;
      verifier: string;
      status: number;
      reasonHash: string | null;
    }
  | { kind: "passport"; sponsor: string; fundId: bigint; newlyCounted: number };

/** Hashes are stored as bare lowercase hex (no 0x), matching the backend's sha256 output. */
function hash(value: unknown, path: string): string {
  return scBytes(value, path).slice(2);
}

function optionalHash(map: Record<string, unknown>, name: string): string | null {
  const v = scOptionalField(map, name);
  if (v === undefined || scTag(v) === "void") return null;
  return hash(v, `value.${name}`);
}

/** Returns null for events this indexer does not track (none today, but forward compatible). */
export function decodeEvent(event: RawEvent): VaultEvent | null {
  const t = event.topicJson;
  if (t.length < 2 || scSymbol(t[0], "topic[0]") !== "bv") return null;
  const name = scSymbol(t[1], "topic[1]");
  const v = scMap(event.valueJson, "value");
  const f = (field: string) => scField(v, field, "value");
  const topic = (i: number) => {
    const x = t[i];
    if (x === undefined) throw new Error(`event ${name} is missing topic[${i}]`);
    return x;
  };

  switch (name) {
    case "init":
      return {
        kind: "init",
        admin: scAddress(f("admin")),
        token: scAddress(f("token")),
        verifierThreshold: scU32(f("verifier_threshold")),
        disputeWindowSecs: scBigInt(f("dispute_window_secs")),
      };
    case "config":
      return {
        kind: "config",
        verifierThreshold: scU32(f("verifier_threshold")),
        disputeWindowSecs: scBigInt(f("dispute_window_secs")),
      };
    case "paused":
      return { kind: "paused", paused: scBool(f("paused")) };
    case "admin":
      return { kind: "admin", admin: scAddress(f("admin")) };
    case "role_set":
      return {
        kind: "role_set",
        account: scAddress(topic(2)),
        role: scU32(f("role")),
        categories: scU32(f("categories")),
        active: scBool(f("active")),
        metadataHash: hash(f("metadata_hash"), "value.metadata_hash"),
      };
    case "player":
      return {
        kind: "player",
        playerId: scBigInt(topic(2)),
        academy: scAddress(f("academy")),
        profileHash: hash(f("profile_hash"), "value.profile_hash"),
        isMinor: scBool(f("is_minor")),
      };
    case "player_ok":
      return {
        kind: "player_ok",
        playerId: scBigInt(topic(2)),
        verifier: scAddress(f("verifier")),
        hasConsent: scBool(f("has_consent")),
      };
    case "fund":
      return {
        kind: "fund",
        fundId: scBigInt(topic(2)),
        playerId: scBigInt(f("player_id")),
        academy: scAddress(f("academy")),
        category: scU32(f("category")),
        target: scBigInt(f("target")),
        metadataHash: hash(f("metadata_hash"), "value.metadata_hash"),
      };
    case "fund_status":
      return { kind: "fund_status", fundId: scBigInt(topic(2)), status: scU32(f("status")) };
    case "contribute":
      return {
        kind: "contribute",
        fundId: scBigInt(topic(2)),
        sponsor: scAddress(topic(3)),
        amount: scBigInt(f("amount")),
        fundRaised: scBigInt(f("fund_raised")),
      };
    case "request":
      return {
        kind: "request",
        requestId: scBigInt(topic(2)),
        fundId: scBigInt(f("fund_id")),
        academy: scAddress(f("academy")),
        supplier: scAddress(f("supplier")),
        amount: scBigInt(f("amount")),
        units: scU32(f("units")),
        detailsHash: hash(f("details_hash"), "value.details_hash"),
      };
    case "invoice":
      return {
        kind: "invoice",
        requestId: scBigInt(topic(2)),
        supplier: scAddress(f("supplier")),
        invoiceHash: hash(f("invoice_hash"), "value.invoice_hash"),
      };
    case "approve":
      return {
        kind: "approve",
        requestId: scBigInt(topic(2)),
        verifier: scAddress(f("verifier")),
        approvals: scU32(f("approvals")),
      };
    case "request_status":
      return {
        kind: "request_status",
        requestId: scBigInt(topic(2)),
        status: scU32(f("status")),
        releasableAt: scBigInt(f("releasable_at")),
        actor: scAddress(f("actor")),
        reasonHash: optionalHash(v, "reason_hash"),
      };
    case "dispute":
      return {
        kind: "dispute",
        disputeId: scBigInt(topic(2)),
        requestId: scBigInt(f("request_id")),
        openedBy: scAddress(f("opened_by")),
        reasonHash: hash(f("reason_hash"), "value.reason_hash"),
      };
    case "dispute_resolved":
      return {
        kind: "dispute_resolved",
        disputeId: scBigInt(topic(2)),
        requestId: scBigInt(f("request_id")),
        upheld: scBool(f("upheld")),
        resolutionHash: hash(f("resolution_hash"), "value.resolution_hash"),
      };
    case "released":
      return {
        kind: "released",
        requestId: scBigInt(topic(2)),
        fundId: scBigInt(f("fund_id")),
        supplier: scAddress(f("supplier")),
        amount: scBigInt(f("amount")),
        invoiceHash: hash(f("invoice_hash"), "value.invoice_hash"),
      };
    case "refund":
      return {
        kind: "refund",
        fundId: scBigInt(topic(2)),
        sponsor: scAddress(topic(3)),
        amount: scBigInt(f("amount")),
      };
    case "milestone":
      return {
        kind: "milestone",
        milestoneId: scBigInt(topic(2)),
        playerId: scBigInt(f("player_id")),
        academy: scAddress(f("academy")),
        milestoneKind: scU32(f("kind")),
        evidenceHash: hash(f("evidence_hash"), "value.evidence_hash"),
      };
    case "milestone_decided":
      return {
        kind: "milestone_decided",
        milestoneId: scBigInt(topic(2)),
        verifier: scAddress(f("verifier")),
        status: scU32(f("status")),
        reasonHash: optionalHash(v, "reason_hash"),
      };
    case "passport":
      return {
        kind: "passport",
        sponsor: scAddress(topic(2)),
        fundId: scBigInt(f("fund_id")),
        newlyCounted: scU32(f("newly_counted")),
      };
    default:
      return null;
  }
}
