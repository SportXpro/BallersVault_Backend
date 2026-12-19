import type { FastifyInstance } from "fastify";

import type { UserRole } from "../domain.ts";
import { commitmentHash, HEX32 } from "../hash.ts";
import { requireAuth } from "../http/context.ts";
import { badRequest, forbidden, notFound } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";

/**
 * Public text whose sha256 the contract stores: fund stories, request details, dispute reasons,
 * dispute resolutions, milestone notes and role registrations. Stored here so anyone can check
 * the on-chain hash against the readable text. Never put personal data in these.
 */
const KINDS: Record<string, { roles: readonly UserRole[]; schema: object }> = {
  fund_metadata: {
    roles: ["academy"],
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "story"],
      properties: {
        title: { type: "string", minLength: 3, maxLength: 100 },
        story: { type: "string", minLength: 10, maxLength: 2000 },
      },
    },
  },
  request_details: {
    roles: ["academy"],
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["description", "items"],
      properties: {
        description: { type: "string", minLength: 3, maxLength: 1000 },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "quantity"],
            properties: {
              name: { type: "string", minLength: 1, maxLength: 100 },
              quantity: { type: "integer", minimum: 1, maximum: 10000 },
              unitPrice: { type: "string", pattern: "^\\d+(\\.\\d{1,7})?$" },
            },
          },
        },
      },
    },
  },
  milestone_note: {
    roles: ["academy"],
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["summary"],
      properties: {
        summary: { type: "string", minLength: 3, maxLength: 1000 },
        evidenceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      },
    },
  },
  dispute_reason: {
    // Anyone signed in may write a reason; the contract decides who may actually dispute.
    roles: ["sponsor", "verifier", "admin", "academy", "supplier"],
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["reason"],
      properties: { reason: { type: "string", minLength: 10, maxLength: 2000 } },
    },
  },
  resolution: {
    roles: ["admin"],
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["decision"],
      properties: { decision: { type: "string", minLength: 10, maxLength: 2000 } },
    },
  },
  role_metadata: {
    roles: ["admin"],
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "country"],
      properties: {
        name: { type: "string", minLength: 2, maxLength: 120 },
        country: { type: "string", minLength: 2, maxLength: 60 },
        website: { type: "string", maxLength: 200 },
        notes: { type: "string", maxLength: 500 },
      },
    },
  },
};

export function commitmentRoutes(app: FastifyInstance, { db }: AppDeps): void {
  // One route per kind so each body gets its own JSON schema validation.
  for (const [kind, rule] of Object.entries(KINDS)) {
    app.post<{ Body: Record<string, unknown> }>(
      `/commitments/${kind}`,
      { schema: { body: rule.schema } },
      async (req, reply) => {
        const auth = requireAuth(req);
        if (!rule.roles.includes(auth.role)) {
          throw forbidden(`Only ${rule.roles.join(", ")} accounts create ${kind} records.`);
        }
        // The hash covers kind + body so the same text can't be replayed as a different kind.
        const hash = commitmentHash({ kind, body: req.body });
        await db.query(
          `INSERT INTO commitments (hash, kind, author, body) VALUES ($1, $2, $3, $4)
           ON CONFLICT (hash) DO NOTHING`,
          [hash, kind, auth.address, JSON.stringify(req.body)],
        );
        reply.status(201);
        return { hash, kind };
      },
    );
  }

  app.get<{ Params: { hash: string } }>("/commitments/:hash", async (req) => {
    if (!HEX32.test(req.params.hash)) throw badRequest("hash must be 64 hex characters.");
    const rows = await db.query<{
      hash: string;
      kind: string;
      author: string;
      body: unknown;
      created_at: unknown;
    }>("SELECT hash, kind, author, body, created_at FROM commitments WHERE hash = $1", [
      req.params.hash,
    ]);
    const row = rows[0];
    if (row === undefined) throw notFound("Commitment");
    return {
      hash: row.hash,
      kind: row.kind,
      author: row.author,
      body: row.body,
      createdAt: row.created_at,
    };
  });
}
