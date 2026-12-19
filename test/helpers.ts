import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite, type Transaction } from "@electric-sql/pglite";
import { Keypair, Networks, Transaction as StellarTx } from "@stellar/stellar-sdk";

import { issueToken } from "../src/auth/jwt.ts";
import { Sep10 } from "../src/auth/sep10.ts";
import type { Config } from "../src/config.ts";
import type { Db } from "../src/db/db.ts";
import type { RawEvent } from "../src/indexer/decode.ts";
import { applyEvent } from "../src/indexer/apply.ts";
import { decodeEvent } from "../src/indexer/decode.ts";
import { createLogger } from "../src/logger.ts";
import { type App, buildApp } from "../src/http/server.ts";
import { memoryStore } from "../src/storage/documents.ts";

/** Real PostgreSQL (embedded), migrated with the shipped migration files. */
export async function testDb(): Promise<Db> {
  const pg = new PGlite();
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const up = readFileSync(join(dir, file), "utf8").split("-- Down Migration")[0] ?? "";
    await pg.exec(up);
  }
  const wrap = (c: PGlite | Transaction): Omit<Db, "tx" | "close"> => ({
    async query<T>(sql: string, params: readonly unknown[] = []) {
      const res = await c.query<T>(sql, params as unknown[]);
      return res.rows;
    },
  });
  return {
    ...wrap(pg),
    tx: (fn) =>
      pg.transaction(async (t) => {
        const inner: Db = {
          ...wrap(t),
          tx: (nested) => nested(inner),
          close: () => Promise.resolve(),
        };
        return fn(inner);
      }),
    close: () => pg.close(),
  };
}

export const SERVER_SECRET = Keypair.random().secret();

export const testConfig: Config = {
  nodeEnv: "test",
  httpHost: "127.0.0.1",
  httpPort: 0,
  databaseUrl: "pglite://memory",
  jwtSecret: "test-secret-test-secret-test-secret-123",
  jwtTtlSeconds: 3600,
  sep10SigningSecret: SERVER_SECRET,
  homeDomain: "ballersvault.test",
  webAuthDomain: "api.ballersvault.test",
  networkPassphrase: Networks.TESTNET,
  rpcUrl: "http://127.0.0.1:1",
  contractId: "",
  indexerEnabled: false,
  indexerStartLedger: 0,
  indexerPollMs: 1000,
  uploadDir: "",
  maxUploadBytes: 1024 * 1024,
  corsOrigins: ["http://localhost:3000"],
};

export async function testApp(): Promise<{ app: App; db: Db }> {
  const db = await testDb();
  const app = await buildApp({
    config: testConfig,
    db,
    logger: createLogger("test"),
    store: memoryStore(),
    sep10: new Sep10({
      signingSecret: SERVER_SECRET,
      homeDomain: testConfig.homeDomain,
      webAuthDomain: testConfig.webAuthDomain,
      networkPassphrase: testConfig.networkPassphrase,
    }),
  });
  return { app, db };
}

export function bearer(
  address: string,
  scope: "web" | "mobile" = "web",
): { authorization: string } {
  return {
    authorization: `Bearer ${issueToken(testConfig.jwtSecret, address, scope, 3600).token}`,
  };
}

/** Signs a SEP-10 challenge the way a wallet would. */
export function signChallenge(xdr: string, kp: Keypair): string {
  const tx = new StellarTx(xdr, Networks.TESTNET);
  tx.sign(kp);
  return tx.toXdr();
}

export const account = () => Keypair.random().publicKey();

// ---- synthetic contract events (JSON ScVal, as Soroban RPC returns with xdrFormat=json) -------

export const sc = {
  sym: (s: string) => ({ symbol: s }),
  u32: (n: number) => ({ u32: n }),
  u64: (n: number | bigint) => ({ u64: String(n) }),
  i128: (n: number | bigint) => ({ i128: String(n) }),
  addr: (a: string) => ({ address: a }),
  bytes: (hex: string) => ({ bytes: hex }),
  bool: (b: boolean) => ({ bool: b }),
  map: (o: Record<string, unknown>) => ({
    map: Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => ({ key: { symbol: k }, val: o[k] })),
  }),
};

let seq = 0;
let ledger = 1000;

export function nextLedger(): number {
  ledger += 1;
  return ledger;
}

export function event(name: string, topics: unknown[], data: Record<string, unknown>): RawEvent {
  seq += 1;
  return {
    id: `${String(ledger).padStart(19, "0")}-${String(seq).padStart(10, "0")}`,
    ledger,
    ledgerClosedAt: new Date(ledger * 5000).toISOString(),
    txHash: `tx${seq}`,
    contractId: "CTEST",
    inSuccessfulContractCall: true,
    topicJson: [sc.sym("bv"), sc.sym(name), ...topics] as RawEvent["topicJson"],
    valueJson: sc.map(data),
  };
}

export async function ingest(db: Db, ...events: RawEvent[]): Promise<void> {
  for (const raw of events) {
    const decoded = decodeEvent(raw);
    if (decoded === null) throw new Error(`undecodable ${raw.id}`);
    await db.tx((tx) => applyEvent(tx, raw, decoded));
  }
}

export const H = (n: number) => n.toString(16).padStart(2, "0").repeat(32);
