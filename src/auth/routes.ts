import { randomInt } from "node:crypto";

import type { FastifyInstance } from "fastify";

import { sha256Hex } from "../hash.ts";
import { requireAuth } from "../http/context.ts";
import { badRequest, conflict, forbidden, unauthorized } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";
import { issueToken } from "./jwt.ts";
import { Sep10Error } from "./sep10.ts";

const PAIRING_TTL_MS = 5 * 60 * 1000;
// Unambiguous alphabet: no 0/O or 1/I.
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function pairingCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++) code += PAIRING_ALPHABET.charAt(randomInt(PAIRING_ALPHABET.length));
  return code;
}

export function authRoutes(app: FastifyInstance, { config, db, sep10 }: AppDeps): void {
  const strict = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

  app.get<{ Querystring: { account?: string } }>("/auth/challenge", strict, (req) => {
    const account = req.query.account ?? "";
    try {
      return {
        transaction: sep10.challenge(account),
        networkPassphrase: config.networkPassphrase,
        serverAccount: sep10.serverAccount,
      };
    } catch (error) {
      if (error instanceof Sep10Error) throw badRequest(error.message, "invalid_account");
      throw error;
    }
  });

  app.post<{ Body: { transaction: string } }>(
    "/auth/token",
    {
      ...strict,
      schema: {
        body: {
          type: "object",
          required: ["transaction"],
          properties: { transaction: { type: "string", minLength: 1, maxLength: 8192 } },
        },
      },
    },
    async (req) => {
      let verified;
      try {
        verified = sep10.verify(req.body.transaction);
      } catch (error) {
        if (error instanceof Sep10Error) throw unauthorized(`Challenge rejected: ${error.message}`);
        throw error;
      }
      const inserted = await db.query(
        `INSERT INTO auth_used_challenges (tx_hash, expires_at) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING tx_hash`,
        [verified.txHash, verified.expiresAt.toISOString()],
      );
      if (inserted.length === 0)
        throw conflict("This challenge was already used. Request a new one.");
      await db.query("DELETE FROM auth_used_challenges WHERE expires_at < now()");
      await db.query(
        "INSERT INTO bv_users (address) VALUES ($1) ON CONFLICT (address) DO NOTHING",
        [verified.account],
      );
      const { token, claims } = issueToken(
        config.jwtSecret,
        verified.account,
        "web",
        config.jwtTtlSeconds,
      );
      return {
        token,
        account: verified.account,
        expiresAt: new Date(claims.exp * 1000).toISOString(),
      };
    },
  );

  /** A wallet-authenticated web session creates a short-lived code to sign in the mobile app. */
  app.post("/auth/pairing-codes", strict, async (req) => {
    const auth = requireAuth(req);
    if (auth.scope !== "web") throw forbidden("Pair a device from a wallet session on the web.");
    const code = pairingCode();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    await db.query(
      "INSERT INTO pairing_codes (code_hash, address, expires_at) VALUES ($1, $2, $3)",
      [sha256Hex(code), auth.address, expiresAt.toISOString()],
    );
    return { code, expiresAt: expiresAt.toISOString() };
  });

  app.post<{ Body: { code: string } }>(
    "/auth/pair",
    {
      ...strict,
      schema: {
        body: {
          type: "object",
          required: ["code"],
          properties: { code: { type: "string", minLength: 8, maxLength: 8 } },
        },
      },
    },
    async (req) => {
      const rows = await db.query<{ address: string }>(
        `UPDATE pairing_codes SET used_at = now()
         WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now()
         RETURNING address`,
        [sha256Hex(req.body.code.toUpperCase())],
      );
      const row = rows[0];
      if (row === undefined) throw unauthorized("That code is invalid, used or expired.");
      const { token, claims } = issueToken(
        config.jwtSecret,
        row.address,
        "mobile",
        config.jwtTtlSeconds,
      );
      return { token, account: row.address, expiresAt: new Date(claims.exp * 1000).toISOString() };
    },
  );

  app.get("/me", async (req) => {
    const auth = requireAuth(req);
    const rows = await db.query<{
      display_name: string | null;
      organization: string | null;
      email: string | null;
    }>("SELECT display_name, organization, email FROM bv_users WHERE address = $1", [auth.address]);
    const u = rows[0];
    return {
      address: auth.address,
      role: auth.role,
      categories: auth.categories,
      scope: auth.scope,
      displayName: u?.display_name ?? null,
      organization: u?.organization ?? null,
      email: u?.email ?? null,
    };
  });

  app.put<{ Body: { displayName?: string; organization?: string; email?: string } }>(
    "/me/profile",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            displayName: { type: "string", maxLength: 80 },
            organization: { type: "string", maxLength: 120 },
            email: { type: "string", maxLength: 200, format: "email" },
          },
        },
      },
    },
    async (req) => {
      const auth = requireAuth(req);
      const { displayName, organization, email } = req.body;
      await db.query(
        `INSERT INTO bv_users (address, display_name, organization, email) VALUES ($1, $2, $3, $4)
         ON CONFLICT (address) DO UPDATE SET
           display_name = COALESCE($2, bv_users.display_name),
           organization = COALESCE($3, bv_users.organization),
           email = COALESCE($4, bv_users.email),
           updated_at = now()`,
        [auth.address, displayName ?? null, organization ?? null, email ?? null],
      );
      return { ok: true };
    },
  );
}
