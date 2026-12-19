import type { Db } from "../db/db.ts";
import { ROLE_NAMES } from "../domain.ts";
import type { RawEvent, VaultEvent } from "./decode.ts";

const RELEASED = 4;
const REJECTED = 5;
const CANCELLED = 6;

/** JSON-safe copy of a decoded event (bigints as strings) for the public activity log. */
function jsonData(e: VaultEvent): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(e).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]),
  );
}

/**
 * Applies one event to the mirror. Idempotent: the event row is inserted first and nothing else
 * happens if it was already recorded. The caller wraps this in a transaction with the cursor.
 *
 * Fund accounting mirrors the contract exactly: a request reserves (`committed`) on submission;
 * rejection or cancellation returns it; release moves it to `released`.
 */
export async function applyEvent(db: Db, raw: RawEvent, e: VaultEvent): Promise<boolean> {
  const inserted = await db.query(
    `INSERT INTO chain_events (id, ledger, ledger_closed_at, tx_hash, name, topics, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [
      raw.id,
      raw.ledger,
      raw.ledgerClosedAt,
      raw.txHash,
      e.kind,
      JSON.stringify(raw.topicJson),
      JSON.stringify(jsonData(e)),
    ],
  );
  if (inserted.length === 0) return false;
  const L = raw.ledger;

  switch (e.kind) {
    case "init":
      await db.query(
        `INSERT INTO chain_config (id, admin, token, verifier_threshold, dispute_window_secs)
         VALUES (1, $1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET admin = $1, token = $2, verifier_threshold = $3,
           dispute_window_secs = $4`,
        [e.admin, e.token, e.verifierThreshold, e.disputeWindowSecs.toString()],
      );
      break;
    case "config":
      await db.query(
        `INSERT INTO chain_config (id, verifier_threshold, dispute_window_secs) VALUES (1, $1, $2)
         ON CONFLICT (id) DO UPDATE SET verifier_threshold = $1, dispute_window_secs = $2`,
        [e.verifierThreshold, e.disputeWindowSecs.toString()],
      );
      break;
    case "paused":
      await db.query(
        `INSERT INTO chain_config (id, paused) VALUES (1, $1)
         ON CONFLICT (id) DO UPDATE SET paused = $1`,
        [e.paused],
      );
      break;
    case "admin":
      await db.query(
        `INSERT INTO chain_config (id, admin) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET admin = $1`,
        [e.admin],
      );
      break;
    case "role_set": {
      const role = ROLE_NAMES[e.role as 1 | 2 | 3];
      await db.query(
        `INSERT INTO chain_roles (address, role, categories, active, metadata_hash, updated_ledger)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (address) DO UPDATE SET role = $2, categories = $3, active = $4,
           metadata_hash = $5, updated_ledger = $6`,
        [e.account, role, e.categories, e.active, e.metadataHash, L],
      );
      break;
    }
    case "player":
      // Also emitted by update_player_profile, which voids verification.
      await db.query(
        `INSERT INTO chain_players (id, academy, profile_hash, is_minor, updated_ledger)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET profile_hash = $3, is_minor = $4, verified_by = NULL,
           has_consent = false, updated_ledger = $5`,
        [e.playerId.toString(), e.academy, e.profileHash, e.isMinor, L],
      );
      break;
    case "player_ok":
      await db.query(
        `UPDATE chain_players SET verified_by = $2, has_consent = $3, updated_ledger = $4 WHERE id = $1`,
        [e.playerId.toString(), e.verifier, e.hasConsent, L],
      );
      break;
    case "fund":
      await db.query(
        `INSERT INTO chain_funds (id, player_id, academy, category, target, metadata_hash,
           created_ledger, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
        [
          e.fundId.toString(),
          e.playerId.toString(),
          e.academy,
          e.category,
          e.target.toString(),
          e.metadataHash,
          L,
          raw.ledgerClosedAt,
        ],
      );
      break;
    case "fund_status":
      await db.query("UPDATE chain_funds SET status = $2 WHERE id = $1", [
        e.fundId.toString(),
        e.status,
      ]);
      break;
    case "contribute":
      await db.query("UPDATE chain_funds SET raised = $2 WHERE id = $1", [
        e.fundId.toString(),
        e.fundRaised.toString(),
      ]);
      await db.query(
        `INSERT INTO chain_contributions (fund_id, sponsor, amount, first_ledger, first_event_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (fund_id, sponsor) DO UPDATE SET amount = chain_contributions.amount + $3`,
        [e.fundId.toString(), e.sponsor, e.amount.toString(), L, raw.id],
      );
      break;
    case "request":
      await db.query(
        `INSERT INTO chain_requests (id, fund_id, academy, supplier, amount, units, details_hash,
           status, created_ledger)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8) ON CONFLICT (id) DO NOTHING`,
        [
          e.requestId.toString(),
          e.fundId.toString(),
          e.academy,
          e.supplier,
          e.amount.toString(),
          e.units,
          e.detailsHash,
          L,
        ],
      );
      await db.query("UPDATE chain_funds SET committed = committed + $2 WHERE id = $1", [
        e.fundId.toString(),
        e.amount.toString(),
      ]);
      break;
    case "invoice":
      await db.query("UPDATE chain_requests SET invoice_hash = $2 WHERE id = $1", [
        e.requestId.toString(),
        e.invoiceHash,
      ]);
      break;
    case "approve":
      await db.query(
        `INSERT INTO chain_approvals (request_id, verifier, ledger) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [e.requestId.toString(), e.verifier, L],
      );
      await db.query("UPDATE chain_requests SET approvals = $2 WHERE id = $1", [
        e.requestId.toString(),
        e.approvals,
      ]);
      break;
    case "request_status": {
      const id = e.requestId.toString();
      await db.query(
        `UPDATE chain_requests SET status = $2::smallint, releasable_at = $3::bigint,
           released_ledger = CASE WHEN $2::smallint = ${RELEASED} THEN $4::bigint ELSE released_ledger END,
           released_tx = CASE WHEN $2::smallint = ${RELEASED} THEN $5::text ELSE released_tx END,
           released_event_id = CASE WHEN $2::smallint = ${RELEASED} THEN $6::text ELSE released_event_id END
         WHERE id = $1::numeric`,
        [id, e.status, e.releasableAt.toString(), L, raw.txHash, raw.id],
      );
      if (e.status === RELEASED) {
        await db.query(
          `UPDATE chain_funds f SET committed = f.committed - r.amount, released = f.released + r.amount
           FROM chain_requests r WHERE r.id = $1 AND f.id = r.fund_id`,
          [id],
        );
      } else if (e.status === REJECTED || e.status === CANCELLED) {
        await db.query(
          `UPDATE chain_funds f SET committed = f.committed - r.amount
           FROM chain_requests r WHERE r.id = $1 AND f.id = r.fund_id`,
          [id],
        );
      }
      break;
    }
    case "dispute":
      await db.query(
        `INSERT INTO chain_disputes (id, request_id, opened_by, reason_hash, opened_ledger)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
        [e.disputeId.toString(), e.requestId.toString(), e.openedBy, e.reasonHash, L],
      );
      break;
    case "dispute_resolved":
      await db.query(
        `UPDATE chain_disputes SET resolved = true, upheld = $2, resolution_hash = $3,
           resolved_ledger = $4 WHERE id = $1`,
        [e.disputeId.toString(), e.upheld, e.resolutionHash, L],
      );
      break;
    case "released":
      // Fund totals move on the accompanying request_status(Released) event; this one carries
      // the receipt, which the activity log keeps.
      break;
    case "refund":
      await db.query("UPDATE chain_funds SET refunded = refunded + $2 WHERE id = $1", [
        e.fundId.toString(),
        e.amount.toString(),
      ]);
      await db.query(
        "UPDATE chain_contributions SET refunded = refunded + $3 WHERE fund_id = $1 AND sponsor = $2",
        [e.fundId.toString(), e.sponsor, e.amount.toString()],
      );
      break;
    case "milestone":
      await db.query(
        `INSERT INTO chain_milestones (id, player_id, academy, kind, evidence_hash, created_ledger)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [
          e.milestoneId.toString(),
          e.playerId.toString(),
          e.academy,
          e.milestoneKind,
          e.evidenceHash,
          L,
        ],
      );
      break;
    case "milestone_decided":
      await db.query(
        `UPDATE chain_milestones SET status = $2, verifier = $3, reason_hash = $4, decided_ledger = $5
         WHERE id = $1`,
        [e.milestoneId.toString(), e.status, e.verifier, e.reasonHash, L],
      );
      break;
    case "passport":
      // On-chain passport sync; the API computes the same figures from the mirror.
      break;
  }
  return true;
}
