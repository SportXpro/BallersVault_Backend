import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError } from "fastify";

import { verifyToken } from "../auth/jwt.ts";
import { authRoutes } from "../auth/routes.ts";
import type { Sep10 } from "../auth/sep10.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db/db.ts";
import type { Logger } from "../logger.ts";
import { commitmentRoutes } from "../modules/commitments.ts";
import { dashboardRoutes } from "../modules/dashboards.ts";
import { directoryRoutes } from "../modules/directory.ts";
import { documentRoutes } from "../modules/documents.ts";
import { ledgerRoutes } from "../modules/ledger.ts";
import { metaRoutes } from "../modules/meta.ts";
import { passportRoutes } from "../modules/passports.ts";
import { playerRoutes } from "../modules/players.ts";
import type { DocumentStore } from "../storage/documents.ts";
import { resolveRole } from "./context.ts";
import { HttpError } from "./errors.ts";

export interface AppDeps {
  readonly config: Config;
  readonly db: Db;
  readonly logger: Logger;
  readonly store: DocumentStore;
  readonly sep10: Sep10;
}

export type App = Awaited<ReturnType<typeof buildApp>>;

export async function buildApp(deps: AppDeps) {
  const app = Fastify({
    loggerInstance: deps.logger,
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });

  await app.register(cors, {
    origin: [...deps.config.corsOrigins],
    methods: ["GET", "POST", "PUT", "PATCH"],
    allowedHeaders: ["authorization", "content-type"],
  });
  await app.register(rateLimit, { max: 300, timeWindow: "1 minute" });
  await app.register(multipart, {
    limits: { fileSize: deps.config.maxUploadBytes, files: 1, fields: 5 },
  });

  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (req) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) return;
    const claims = verifyToken(deps.config.jwtSecret, header.slice(7));
    if (claims === null) return; // Treated as anonymous; protected routes answer 401.
    const { role, categories } = await resolveRole(deps.db, claims.sub);
    req.auth = { address: claims.sub, scope: claims.scope, role, categories };
  });

  app.setErrorHandler((error: FastifyError, req, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ error: error.code, message: error.message });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if ((error as { validation?: unknown }).validation !== undefined) {
      return reply.status(400).send({ error: "validation", message: error.message });
    }
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.status(status).send({ error: "request", message: error.message });
    }
    req.log.error({ err: error }, "unhandled error");
    return reply.status(500).send({ error: "internal", message: "Something went wrong." });
  });

  await app.register((scope) => {
    metaRoutes(scope, deps);
    authRoutes(scope, deps);
    directoryRoutes(scope, deps);
    playerRoutes(scope, deps);
    documentRoutes(scope, deps);
    commitmentRoutes(scope, deps);
    ledgerRoutes(scope, deps);
    passportRoutes(scope, deps);
    dashboardRoutes(scope, deps);
    return Promise.resolve();
  });

  return app;
}
