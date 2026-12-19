import type { FastifyInstance } from "fastify";

import { categoriesFromMask } from "../domain.ts";
import { badRequest } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";

/** Public list of registered academies, suppliers and verifiers (on-chain roles). */
export function directoryRoutes(app: FastifyInstance, { db }: AppDeps): void {
  app.get<{ Querystring: { role?: string } }>("/directory", async (req) => {
    const role = req.query.role ?? null;
    if (role !== null && !["academy", "supplier", "verifier"].includes(role)) {
      throw badRequest("role must be academy, supplier or verifier.");
    }
    const rows = await db.query<{
      address: string;
      role: string;
      categories: number;
      metadata_hash: string;
      display_name: string | null;
      organization: string | null;
      meta: Record<string, unknown> | null;
    }>(
      `SELECT r.address, r.role, r.categories, r.metadata_hash, u.display_name, u.organization,
              c.body AS meta
       FROM chain_roles r
       LEFT JOIN bv_users u ON u.address = r.address
       LEFT JOIN commitments c ON c.hash = r.metadata_hash
       WHERE r.active AND ($1::text IS NULL OR r.role = $1)
       ORDER BY r.role, COALESCE(u.organization, u.display_name, r.address)`,
      [role],
    );
    return {
      entries: rows.map((r) => ({
        address: r.address,
        role: r.role,
        categories: r.role === "supplier" ? categoriesFromMask(r.categories) : [],
        name:
          (typeof r.meta?.name === "string" ? r.meta.name : null) ??
          r.organization ??
          r.display_name,
        country: typeof r.meta?.country === "string" ? r.meta.country : null,
        website: typeof r.meta?.website === "string" ? r.meta.website : null,
        metadataHash: r.metadata_hash,
      })),
    };
  });
}
