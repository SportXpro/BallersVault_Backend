import type { FastifyInstance } from "fastify";

import type { AppDeps } from "../http/server.ts";

export function metaRoutes(app: FastifyInstance, { db, config }: AppDeps): void {
  app.get("/health", async (_req, reply) => {
    try {
      await db.query("SELECT 1");
      const state = await db.query<{ last_ledger: string; updated_at: unknown }>(
        "SELECT last_ledger::text AS last_ledger, updated_at FROM indexer_state WHERE id = 1",
      );
      return {
        status: "ok",
        indexer: config.indexerEnabled
          ? {
              lastLedger: Number(state[0]?.last_ledger ?? 0),
              updatedAt: state[0]?.updated_at ?? null,
            }
          : "disabled",
      };
    } catch {
      return reply.status(503).send({ status: "unavailable" });
    }
  });

  /** What clients need to build transactions against the right network and contract. */
  app.get("/config", async () => {
    const rows = await db.query<{
      token: string | null;
      admin: string | null;
      verifier_threshold: number | null;
      dispute_window_secs: string | null;
      paused: boolean;
    }>(
      `SELECT token, admin, verifier_threshold, dispute_window_secs::text AS dispute_window_secs, paused
       FROM chain_config WHERE id = 1`,
    );
    const c = rows[0];
    return {
      networkPassphrase: config.networkPassphrase,
      rpcUrl: config.rpcUrl,
      contractId: config.contractId === "" ? null : config.contractId,
      token: c?.token ?? null,
      admin: c?.admin ?? null,
      verifierThreshold: c?.verifier_threshold ?? null,
      disputeWindowSecs: c?.dispute_window_secs == null ? null : Number(c.dispute_window_secs),
      paused: c?.paused ?? false,
    };
  });

  app.get("/stats", async () => {
    const [row] = await db.query<{
      raised: string | null;
      released: string | null;
      players: string;
      sponsors: string;
      purchases: string;
      milestones: string;
    }>(
      `SELECT (SELECT sum(raised)::text FROM chain_funds) AS raised,
              (SELECT sum(released)::text FROM chain_funds) AS released,
              (SELECT count(*)::text FROM chain_players WHERE verified_by IS NOT NULL) AS players,
              (SELECT count(DISTINCT sponsor)::text FROM chain_contributions) AS sponsors,
              (SELECT count(*)::text FROM chain_requests WHERE status = 4) AS purchases,
              (SELECT count(*)::text FROM chain_milestones WHERE status = 1) AS milestones`,
    );
    return {
      totalRaised: row?.raised ?? "0",
      totalReleased: row?.released ?? "0",
      verifiedPlayers: Number(row?.players ?? 0),
      sponsors: Number(row?.sponsors ?? 0),
      verifiedPurchases: Number(row?.purchases ?? 0),
      verifiedMilestones: Number(row?.milestones ?? 0),
    };
  });
}
