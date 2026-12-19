import type { FastifyInstance } from "fastify";

import { requireRole } from "../http/context.ts";
import type { AppDeps } from "../http/server.ts";
import {
  DISPUTE_SELECT,
  type DisputeRow,
  disputeView,
  FUND_SELECT,
  type FundRow,
  fundView,
  MILESTONE_SELECT,
  type MilestoneRow,
  milestoneView,
  REQUEST_SELECT,
  type RequestRow,
  requestView,
} from "./ledger.ts";
import { PLAYER_SELECT, type PlayerRow, privatePlayer } from "./players.ts";

/** Work queues per role. Each returns only what that role acts on. */
export function dashboardRoutes(app: FastifyInstance, { db }: AppDeps): void {
  app.get("/academy/overview", async (req) => {
    const auth = requireRole(req, "academy");
    const [players, funds, requests, milestones] = await Promise.all([
      db.query<PlayerRow>(
        `${PLAYER_SELECT} WHERE p.academy_address = $1 ORDER BY p.created_at DESC`,
        [auth.address],
      ),
      db.query<FundRow>(`${FUND_SELECT} WHERE f.academy = $1 ORDER BY f.id DESC`, [auth.address]),
      db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.academy = $1 ORDER BY r.id DESC`, [
        auth.address,
      ]),
      db.query<MilestoneRow>(`${MILESTONE_SELECT} WHERE academy = $1 ORDER BY id DESC`, [
        auth.address,
      ]),
    ]);
    return {
      players: players.map((p) => privatePlayer(p)),
      funds: funds.map(fundView),
      requests: requests.map(requestView),
      milestones: milestones.map(milestoneView),
    };
  });

  app.get("/verifier/queue", async (req) => {
    const auth = requireRole(req, "verifier");
    const [players, requests, mine, milestones, disputes] = await Promise.all([
      // Registered on-chain, not yet verified: identity and (for minors) consent to check.
      db.query<PlayerRow>(
        `${PLAYER_SELECT} WHERE cp.id IS NOT NULL AND cp.verified_by IS NULL ORDER BY p.created_at`,
      ),
      db.query<RequestRow>(`${REQUEST_SELECT} WHERE r.status = 1 ORDER BY r.id`),
      db.query<{ request_id: string }>(
        "SELECT request_id::text AS request_id FROM chain_approvals WHERE verifier = $1",
        [auth.address],
      ),
      db.query<MilestoneRow>(`${MILESTONE_SELECT} WHERE status = 0 ORDER BY id`),
      db.query<DisputeRow>(`${DISPUTE_SELECT} WHERE d.resolved = false ORDER BY d.id`),
    ]);
    const approved = new Set(mine.map((m) => m.request_id));
    return {
      players: players.map((p) => privatePlayer(p)),
      requests: requests
        .filter((r) => r.academy !== auth.address && r.supplier !== auth.address)
        .map((r) => ({ ...requestView(r), approvedByMe: approved.has(r.id) })),
      milestones: milestones.filter((m) => m.academy !== auth.address).map(milestoneView),
      disputes: disputes.map(disputeView),
    };
  });

  app.get("/supplier/requests", async (req) => {
    const auth = requireRole(req, "supplier");
    const rows = await db.query<RequestRow>(
      `${REQUEST_SELECT} WHERE r.supplier = $1 ORDER BY r.id DESC`,
      [auth.address],
    );
    return { requests: rows.map(requestView) };
  });

  app.get("/admin/overview", async (req) => {
    requireRole(req, "admin");
    const [disputes, roles, config] = await Promise.all([
      db.query<DisputeRow>(`${DISPUTE_SELECT} WHERE d.resolved = false ORDER BY d.id`),
      db.query<{
        address: string;
        role: string;
        categories: number;
        active: boolean;
        name: string | null;
      }>(
        `SELECT r.address, r.role, r.categories, r.active, COALESCE(u.organization, u.display_name) AS name
         FROM chain_roles r LEFT JOIN bv_users u ON u.address = r.address ORDER BY r.role, r.address`,
      ),
      db.query<{
        verifier_threshold: number | null;
        dispute_window_secs: string | null;
        paused: boolean;
      }>(
        "SELECT verifier_threshold, dispute_window_secs::text AS dispute_window_secs, paused FROM chain_config WHERE id = 1",
      ),
    ]);
    const c = config[0];
    return {
      disputes: disputes.map(disputeView),
      roles,
      config: {
        verifierThreshold: c?.verifier_threshold ?? null,
        disputeWindowSecs:
          c?.dispute_window_secs === null || c === undefined ? null : Number(c.dispute_window_secs),
        paused: c?.paused ?? false,
      },
    };
  });
}
