import { Sep10 } from "./auth/sep10.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { pgDb } from "./db/db.ts";
import { buildApp } from "./http/server.ts";
import { rpcSource, startIndexer } from "./indexer/indexer.ts";
import { createLogger } from "./logger.ts";
import { diskStore } from "./storage/documents.ts";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(78); // EX_CONFIG
    }
    throw error;
  }
  const logger = createLogger(config.nodeEnv);
  const db = pgDb(config.databaseUrl);

  // Refuse to serve against an unmigrated database rather than failing on the first query.
  try {
    await db.query("SELECT 1 FROM bv_migrations LIMIT 1");
  } catch {
    logger.fatal("Database is not migrated. Run `npm run migrate:up` first.");
    process.exit(78);
  }

  const app = await buildApp({
    config,
    db,
    logger,
    store: diskStore(config.uploadDir),
    sep10: new Sep10({
      signingSecret: config.sep10SigningSecret,
      homeDomain: config.homeDomain,
      webAuthDomain: config.webAuthDomain,
      networkPassphrase: config.networkPassphrase,
    }),
  });

  const stopIndexer = config.indexerEnabled
    ? startIndexer(
        db,
        rpcSource(config.rpcUrl),
        {
          contractId: config.contractId,
          startLedger: config.indexerStartLedger,
          pollMs: config.indexerPollMs,
        },
        logger,
      )
    : () => undefined;

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    stopIndexer();
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: config.httpHost, port: config.httpPort });
}

await main();
