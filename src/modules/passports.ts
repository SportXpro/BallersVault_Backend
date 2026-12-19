import { StrKey } from "@stellar/stellar-sdk";
import type { FastifyInstance } from "fastify";

import type { Db } from "../db/db.ts";
import { categoryName } from "../domain.ts";
import { badRequest } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";

/**
 * Sponsor Impact Passport, computed from the indexed contract state with the same rules as the
 * contract's `sync_passport`: a released payment counts for a sponsor only if it was released
 * after that sponsor's first contribution to the fund. It is a record of impact, not an
 * ownership interest in any player.
 */
export async function computePassport(db: Db, sponsor: string) {
  const [totals] = await db.query<{
    players: string;
    funds: string;
    contributed: string | null;
    refunded: string | null;
  }>(
    `SELECT count(DISTINCT f.player_id)::text AS players, count(*)::text AS funds,
            sum(c.amount)::text AS contributed, sum(c.refunded)::text AS refunded
     FROM chain_contributions c JOIN chain_funds f ON f.id = c.fund_id
     WHERE c.sponsor = $1`,
    [sponsor],
  );
  const receipts = await db.query<{
    request_id: string;
    fund_id: string;
    category: number;
    units: number;
    amount: string;
    supplier: string;
    supplier_name: string | null;
    invoice_hash: string | null;
    released_ledger: string;
    released_tx: string | null;
    title: string | null;
  }>(
    `SELECT r.id::text AS request_id, r.fund_id::text AS fund_id, f.category, r.units,
            r.amount::text AS amount, r.supplier,
            COALESCE(u.organization, u.display_name) AS supplier_name, r.invoice_hash,
            r.released_ledger::text AS released_ledger, r.released_tx, m.body->>'title' AS title
     FROM chain_contributions c
     JOIN chain_requests r ON r.fund_id = c.fund_id AND r.status = 4
          AND r.released_event_id > c.first_event_id
     JOIN chain_funds f ON f.id = c.fund_id
     LEFT JOIN commitments m ON m.hash = f.metadata_hash
     LEFT JOIN bv_users u ON u.address = r.supplier
     WHERE c.sponsor = $1
     ORDER BY r.released_event_id DESC`,
    [sponsor],
  );

  let equipment = 0;
  let training = 0;
  let journeys = 0;
  let other = 0;
  for (const r of receipts) {
    const c = categoryName(r.category);
    if (c === "equipment") equipment += 1;
    else if (c === "training") training += r.units;
    else if (c === "travel" || c === "trial") journeys += 1;
    else other += 1;
  }

  return {
    sponsor,
    playersSupported: Number(totals?.players ?? 0),
    fundsSupported: Number(totals?.funds ?? 0),
    totalContributed: totals?.contributed ?? "0",
    totalRefunded: totals?.refunded ?? "0",
    equipmentPurchasesVerified: equipment,
    trainingSessionsFunded: training,
    trialJourneysFunded: journeys,
    otherPurchasesVerified: other,
    // Each line is a verifiable on-chain release: who was paid, how much, against which invoice.
    receipts: receipts.map((r) => ({
      requestId: r.request_id,
      fundId: r.fund_id,
      fundTitle: r.title,
      category: categoryName(r.category),
      units: r.units,
      amount: r.amount,
      supplier: r.supplier,
      supplierName: r.supplier_name,
      invoiceHash: r.invoice_hash,
      releasedLedger: Number(r.released_ledger),
      releasedTx: r.released_tx,
    })),
  };
}

export function passportRoutes(app: FastifyInstance, { db }: AppDeps): void {
  app.get<{ Params: { address: string } }>("/passports/:address", async (req) => {
    const { address } = req.params;
    if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address)) {
      throw badRequest("address must be a Stellar account (G...) or contract (C...).");
    }
    const displayName = await db.query<{ display_name: string | null }>(
      "SELECT display_name FROM bv_users WHERE address = $1",
      [address],
    );
    return {
      ...(await computePassport(db, address)),
      displayName: displayName[0]?.display_name ?? null,
    };
  });
}
