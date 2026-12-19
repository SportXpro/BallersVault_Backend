import type { FastifyRequest } from "fastify";

import type { TokenClaims } from "../auth/jwt.ts";
import type { Db } from "../db/db.ts";
import type { UserRole } from "../domain.ts";
import { forbidden, unauthorized } from "./errors.ts";

export interface AuthContext {
  readonly address: string;
  readonly scope: TokenClaims["scope"];
  /** Resolved from the chain mirror on every request, so a revoked role stops working at once. */
  readonly role: UserRole;
  readonly categories: number;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export async function resolveRole(
  db: Db,
  address: string,
): Promise<{ role: UserRole; categories: number }> {
  const cfg = await db.query<{ admin: string | null }>(
    "SELECT admin FROM chain_config WHERE id = 1",
  );
  if (cfg[0]?.admin === address) return { role: "admin", categories: 0 };
  const rows = await db.query<{ role: UserRole; categories: number; active: boolean }>(
    "SELECT role, categories, active FROM chain_roles WHERE address = $1",
    [address],
  );
  const r = rows[0];
  if (r?.active === true) return { role: r.role, categories: r.categories };
  return { role: "sponsor", categories: 0 };
}

export function requireAuth(req: FastifyRequest): AuthContext {
  if (req.auth === null) throw unauthorized();
  return req.auth;
}

export function requireRole(req: FastifyRequest, ...roles: UserRole[]): AuthContext {
  const auth = requireAuth(req);
  if (!roles.includes(auth.role)) {
    throw forbidden(`This action needs one of these roles: ${roles.join(", ")}.`);
  }
  return auth;
}
