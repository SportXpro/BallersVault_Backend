import type { Db } from "../db/db.ts";
import type { Logger } from "../logger.ts";
import { applyEvent } from "./apply.ts";
import { decodeEvent, type RawEvent } from "./decode.ts";

export interface EventsPage {
  readonly events: readonly RawEvent[];
  readonly cursor: string | null;
  readonly latestLedger: number;
  readonly oldestLedger: number;
}

export interface EventSource {
  events(q: {
    contractId: string;
    cursor?: string;
    startLedger?: number;
    limit: number;
  }): Promise<EventsPage>;
  latestLedger(): Promise<number>;
}

/** Soroban RPC over fetch, with `xdrFormat: "json"` so ScVals arrive decoded. */
export function rpcSource(url: string, timeoutMs = 15_000): EventSource {
  async function call(method: string, params: unknown): Promise<unknown> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (body.error !== undefined)
      throw new Error(`${method}: ${body.error.message ?? "RPC error"}`);
    return body.result;
  }
  return {
    async latestLedger() {
      const r = (await call("getLatestLedger", {})) as { sequence: number };
      return r.sequence;
    },
    async events({ contractId, cursor, startLedger, limit }) {
      const r = (await call("getEvents", {
        ...(cursor === undefined ? { startLedger } : {}),
        filters: [{ type: "contract", contractIds: [contractId] }],
        pagination: cursor === undefined ? { limit } : { cursor, limit },
        xdrFormat: "json",
      })) as { events?: RawEvent[]; cursor?: string; latestLedger: number; oldestLedger: number };
      return {
        events: r.events ?? [],
        cursor: r.cursor ?? null,
        latestLedger: r.latestLedger,
        oldestLedger: r.oldestLedger,
      };
    },
  };
}

/**
 * Pulls one page of contract events and applies it with the cursor in a single transaction, so
 * a crash between the two can never skip or double-apply an event.
 */
export async function indexOnce(
  db: Db,
  source: EventSource,
  contractId: string,
  startLedger: number,
  log: Logger,
): Promise<number> {
  const [state] = await db.query<{ cursor: string | null; last_ledger: string }>(
    "SELECT cursor, last_ledger::text AS last_ledger FROM indexer_state WHERE id = 1",
  );
  let start = startLedger;
  if (state?.cursor == null && start === 0) {
    // No configured start: begin inside the RPC's retention window.
    const latest = await source.latestLedger();
    start = Math.max(1, latest - 17_000);
  }
  const page = await source.events({
    contractId,
    ...(state?.cursor == null ? { startLedger: start } : { cursor: state.cursor }),
    limit: 200,
  });

  return db.tx(async (tx) => {
    let applied = 0;
    let lastLedger = Number(state?.last_ledger ?? 0);
    for (const raw of page.events) {
      if (raw.inSuccessfulContractCall === false) continue;
      const event = decodeEvent(raw);
      if (event === null) continue;
      if (await applyEvent(tx, raw, event)) applied += 1;
      lastLedger = Math.max(lastLedger, raw.ledger);
    }
    await tx.query(
      `INSERT INTO indexer_state (id, cursor, last_ledger, updated_at) VALUES (1, $1, $2, now())
       ON CONFLICT (id) DO UPDATE SET cursor = COALESCE($1, indexer_state.cursor), last_ledger = $2,
         updated_at = now()`,
      [page.cursor, lastLedger],
    );
    if (applied > 0) log.info({ applied, lastLedger }, "indexed contract events");
    return applied;
  });
}

export function startIndexer(
  db: Db,
  source: EventSource,
  opts: { contractId: string; startLedger: number; pollMs: number },
  log: Logger,
): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let backoff = opts.pollMs;
  const tick = async () => {
    if (stopped) return;
    try {
      const applied = await indexOnce(db, source, opts.contractId, opts.startLedger, log);
      backoff = opts.pollMs;
      // A full page means more is waiting: go again immediately.
      timer = setTimeout(() => void tick(), applied >= 200 ? 0 : opts.pollMs);
    } catch (error) {
      log.warn({ err: error }, "indexer pass failed; backing off");
      backoff = Math.min(backoff * 2, 60_000);
      timer = setTimeout(() => void tick(), backoff);
    }
  };
  void tick();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
