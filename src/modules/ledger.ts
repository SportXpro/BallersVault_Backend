import type { FastifyInstance } from "fastify";

import type { Db } from "../db/db.ts";
import {
  CATEGORIES,
  categoryName,
  FUND_STATUSES,
  fundStatusName,
  milestoneKindName,
  milestoneStatusName,
  REQUEST_STATUSES,
  requestStatusName,
} from "../domain.ts";
import { badRequest, notFound } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";
import { PLAYER_SELECT, type PlayerRow, publicPlayer } from "./players.ts";

const ID = /^\d{1,20}$/;
function chainId(value: string | undefined, what: string): string | null {
  if (value === undefined || value === "") return null;
  if (!ID.test(value)) throw badRequest(`${what} must be a numeric on-chain id.`);
  return value;
}
function indexOf(list: readonly string[], value: string | undefined, what: string): number | null {
  if (value === undefined || value === "") return null;
  const i = list.indexOf(value);
  if (i < 0) throw badRequest(`${what} must be one of: ${list.join(", ")}.`);
  return i;
}

// ---- funds ------------------------------------------------------------------------------------

export interface FundRow {
  id: string;
  player_id: string;
  academy: string;
  category: number;
  target: string;
  raised: string;
  committed: string;
  released: string;
  refunded: string;
  status: number;
  metadata_hash: string;
  created_at: string | Date;
  sponsor_count: string;
  title: string | null;
  story: string | null;
}

export const FUND_SELECT = `
  SELECT f.id::text AS id, f.player_id::text AS player_id, f.academy, f.category,
         f.target::text AS target, f.raised::text AS raised, f.committed::text AS committed,
         f.released::text AS released, f.refunded::text AS refunded, f.status, f.metadata_hash,
         f.created_at,
         (SELECT count(*)::text FROM chain_contributions c WHERE c.fund_id = f.id) AS sponsor_count,
         m.body->>'title' AS title, m.body->>'story' AS story
  FROM chain_funds f LEFT JOIN commitments m ON m.hash = f.metadata_hash`;

export function fundView(f: FundRow) {
  const available =
    BigInt(f.raised) - BigInt(f.committed) - BigInt(f.released) - BigInt(f.refunded);
  return {
    id: f.id,
    chainPlayerId: f.player_id,
    academy: f.academy,
    category: categoryName(f.category),
    status: fundStatusName(f.status),
    target: f.target,
    raised: f.raised,
    committed: f.committed,
    released: f.released,
    refunded: f.refunded,
    available: available.toString(),
    sponsorCount: Number(f.sponsor_count),
    metadataHash: f.metadata_hash,
    title: f.title,
    story: f.story,
    createdAt: f.created_at,
  };
}

async function playerForChainId(db: Db, chainPlayerId: string) {
  const rows = await db.query<PlayerRow>(`${PLAYER_SELECT} WHERE cp.id = $1`, [chainPlayerId]);
  const row = rows[0];
  return row === undefined ? null : publicPlayer(row);
}

// ---- requests ---------------------------------------------------------------------------------

export interface RequestRow {
  id: string;
  fund_id: string;
  academy: string;
  supplier: string;
  amount: string;
  units: number;
  details_hash: string;
  invoice_hash: string | null;
  approvals: number;
  status: number;
  releasable_at: string;
  created_ledger: string;
  released_ledger: string | null;
  released_tx: string | null;
  category: number;
  description: string | null;
  items: unknown;
  supplier_name: string | null;
}

export const REQUEST_SELECT = `
  SELECT r.id::text AS id, r.fund_id::text AS fund_id, r.academy, r.supplier, r.amount::text AS amount,
         r.units, r.details_hash, r.invoice_hash, r.approvals, r.status,
         r.releasable_at::text AS releasable_at, r.created_ledger::text AS created_ledger,
         r.released_ledger::text AS released_ledger, r.released_tx, f.category,
         d.body->>'description' AS description, d.body->'items' AS items,
         COALESCE(u.organization, u.display_name) AS supplier_name
  FROM chain_requests r
  JOIN chain_funds f ON f.id = r.fund_id
  LEFT JOIN commitments d ON d.hash = r.details_hash
  LEFT JOIN bv_users u ON u.address = r.supplier`;

export function requestView(r: RequestRow) {
  return {
    id: r.id,
    fundId: r.fund_id,
    academy: r.academy,
    supplier: r.supplier,
    supplierName: r.supplier_name,
    amount: r.amount,
    units: r.units,
    category: categoryName(r.category),
    status: requestStatusName(r.status),
    approvals: r.approvals,
    detailsHash: r.details_hash,
    description: r.description,
    items: r.items,
    invoiceHash: r.invoice_hash,
    releasableAt: Number(r.releasable_at),
    createdLedger: Number(r.created_ledger),
    releasedLedger: r.released_ledger === null ? null : Number(r.released_ledger),
    releasedTx: r.released_tx,
  };
}

// ---- milestones -------------------------------------------------------------------------------

export interface MilestoneRow {
  id: string;
  player_id: string;
  academy: string;
  kind: number;
  evidence_hash: string;
  status: number;
  verifier: string | null;
  reason_hash: string | null;
  created_ledger: string;
  decided_ledger: string | null;
}

export const MILESTONE_SELECT = `
  SELECT id::text AS id, player_id::text AS player_id, academy, kind, evidence_hash, status,
         verifier, reason_hash, created_ledger::text AS created_ledger,
         decided_ledger::text AS decided_ledger
  FROM chain_milestones`;

export function milestoneView(m: MilestoneRow) {
  return {
    id: m.id,
    chainPlayerId: m.player_id,
    academy: m.academy,
    kind: milestoneKindName(m.kind),
    status: milestoneStatusName(m.status),
    evidenceHash: m.evidence_hash,
    verifier: m.verifier,
    reasonHash: m.reason_hash,
    createdLedger: Number(m.created_ledger),
    decidedLedger: m.decided_ledger === null ? null : Number(m.decided_ledger),
  };
}

// ---- disputes ---------------------------------------------------------------------------------

export interface DisputeRow {
  id: string;
  request_id: string;
  opened_by: string;
  reason_hash: string;
  resolved: boolean;
  upheld: boolean | null;
  resolution_hash: string | null;
  reason: string | null;
  decision: string | null;
}

export const DISPUTE_SELECT = `
  SELECT d.id::text AS id, d.request_id::text AS request_id, d.opened_by, d.reason_hash, d.resolved,
         d.upheld, d.resolution_hash, r.body->>'reason' AS reason, s.body->>'decision' AS decision
  FROM chain_disputes d
  LEFT JOIN commitments r ON r.hash = d.reason_hash
  LEFT JOIN commitments s ON s.hash = d.resolution_hash`;

export function disputeView(d: DisputeRow) {
  return {
    id: d.id,
    requestId: d.request_id,
    openedBy: d.opened_by,
    reasonHash: d.reason_hash,
    reason: d.reason,
    resolved: d.resolved,
    upheld: d.upheld,
    resolutionHash: d.resolution_hash,
    decision: d.decision,
  };
}

// ---- routes -----------------------------------------------------------------------------------

export function ledgerRoutes(app: FastifyInstance, { db }: AppDeps): void {
  app.get<{
    Querystring: { status?: string; category?: string; playerId?: string; academy?: string };
  }>("/funds", async (req) => {
    const q = req.query;
    const rows = await db.query<FundRow>(
      `${FUND_SELECT}
         WHERE ($1::int IS NULL OR f.status = $1) AND ($2::int IS NULL OR f.category = $2)
           AND ($3::numeric IS NULL OR f.player_id = $3) AND ($4::text IS NULL OR f.academy = $4)
         ORDER BY f.id DESC LIMIT 200`,
      [
        indexOf(FUND_STATUSES, q.status, "status"),
        indexOf(CATEGORIES, q.category, "category"),
        chainId(q.playerId, "playerId"),
        q.academy ?? null,
      ],
    );
    return { funds: rows.map(fundView) };
  });

  app.get<{ Params: { id: string } }>("/funds/:id", async (req) => {
    const id = chainId(req.params.id, "id");
    const rows = await db.query<FundRow>(`${FUND_SELECT} WHERE f.id = $1`, [id]);
    const fund = rows[0];
    if (fund === undefined) throw notFound("Fund");
    const [player, contributions, requests] = await Promise.all([
      playerForChainId(db, fund.player_id),
      db.query<{ sponsor: string; amount: string; refunded: string; name: string | null }>(
        `SELECT c.sponsor, c.amount::text AS amount, c.refunded::text AS refunded,
                u.display_name AS name
         FROM chain_contributions c LEFT JOIN bv_users u ON u.address = c.sponsor
         WHERE c.fund_id = $1 ORDER BY c.amount DESC`,
        [id],
      ),
      db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.fund_id = $1 ORDER BY r.id DESC`, [id]),
    ]);
    return {
      fund: fundView(fund),
      player,
      contributions: contributions.map((c) => ({
        sponsor: c.sponsor,
        displayName: c.name,
        amount: c.amount,
        refunded: c.refunded,
      })),
      requests: requests.map(requestView),
    };
  });

  app.get<{
    Querystring: { status?: string; fundId?: string; supplier?: string; academy?: string };
  }>("/requests", async (req) => {
    const q = req.query;
    const rows = await db.query<RequestRow>(
      `${REQUEST_SELECT}
         WHERE ($1::int IS NULL OR r.status = $1) AND ($2::numeric IS NULL OR r.fund_id = $2)
           AND ($3::text IS NULL OR r.supplier = $3) AND ($4::text IS NULL OR r.academy = $4)
         ORDER BY r.id DESC LIMIT 200`,
      [
        indexOf(REQUEST_STATUSES, q.status, "status"),
        chainId(q.fundId, "fundId"),
        q.supplier ?? null,
        q.academy ?? null,
      ],
    );
    return { requests: rows.map(requestView) };
  });

  app.get<{ Params: { id: string } }>("/requests/:id", async (req) => {
    const id = chainId(req.params.id, "id");
    const rows = await db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
    const request = rows[0];
    if (request === undefined) throw notFound("Request");
    const [approvals, disputes] = await Promise.all([
      db.query<{ verifier: string; ledger: string; name: string | null }>(
        `SELECT a.verifier, a.ledger::text AS ledger, COALESCE(u.organization, u.display_name) AS name
         FROM chain_approvals a LEFT JOIN bv_users u ON u.address = a.verifier
         WHERE a.request_id = $1 ORDER BY a.ledger`,
        [id],
      ),
      db.query<DisputeRow>(`${DISPUTE_SELECT} WHERE d.request_id = $1 ORDER BY d.id`, [id]),
    ]);
    return {
      request: requestView(request),
      approvals: approvals.map((a) => ({
        verifier: a.verifier,
        name: a.name,
        ledger: Number(a.ledger),
      })),
      disputes: disputes.map(disputeView),
    };
  });

  app.get<{ Querystring: { playerId?: string; status?: string } }>("/milestones", async (req) => {
    const rows = await db.query<MilestoneRow>(
      `${MILESTONE_SELECT}
       WHERE ($1::numeric IS NULL OR player_id = $1) AND ($2::int IS NULL OR status = $2)
       ORDER BY id DESC LIMIT 200`,
      [
        chainId(req.query.playerId, "playerId"),
        indexOf(["pending", "verified", "rejected"], req.query.status, "status"),
      ],
    );
    return { milestones: rows.map(milestoneView) };
  });

  app.get<{ Querystring: { resolved?: string } }>("/disputes", async (req) => {
    const resolved = req.query.resolved === undefined ? null : req.query.resolved === "true";
    const rows = await db.query<DisputeRow>(
      `${DISPUTE_SELECT} WHERE ($1::boolean IS NULL OR d.resolved = $1) ORDER BY d.id DESC LIMIT 200`,
      [resolved],
    );
    return { disputes: rows.map(disputeView) };
  });

  /** The transparent ledger: every indexed contract event, newest first. */
  app.get<{ Querystring: { before?: string } }>("/activity", async (req) => {
    const rows = await db.query<{
      id: string;
      ledger: string;
      ledger_closed_at: string | Date;
      tx_hash: string;
      name: string;
      data: unknown;
    }>(
      `SELECT id, ledger::text AS ledger, ledger_closed_at, tx_hash, name, data FROM chain_events
       WHERE ($1::text IS NULL OR id < $1) ORDER BY id DESC LIMIT 50`,
      [req.query.before ?? null],
    );
    return {
      events: rows.map((e) => ({
        id: e.id,
        ledger: Number(e.ledger),
        closedAt: e.ledger_closed_at,
        txHash: e.tx_hash,
        name: e.name,
        data: e.data,
      })),
    };
  });
}
