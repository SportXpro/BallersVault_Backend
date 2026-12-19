import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";

import type { Db } from "../db/db.ts";
import { sha256Hex } from "../hash.ts";
import { type AuthContext, requireAuth } from "../http/context.ts";
import { badRequest, forbidden, HttpError, notFound } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";
import { loadPlayer } from "./players.ts";

const KINDS = [
  "invoice",
  "milestone_evidence",
  "guardian_consent",
  "identity",
  "receipt",
  "other",
] as const;
type Kind = (typeof KINDS)[number];

const CONTENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
]);

/** Which roles may upload which kind, and whether the document must name a player. */
const UPLOAD_RULES: Record<Kind, { roles: readonly string[]; needsPlayer: boolean }> = {
  invoice: { roles: ["supplier"], needsPlayer: false },
  receipt: { roles: ["supplier", "academy"], needsPlayer: false },
  milestone_evidence: { roles: ["academy"], needsPlayer: true },
  guardian_consent: { roles: ["academy"], needsPlayer: true },
  identity: { roles: ["academy"], needsPlayer: true },
  other: { roles: ["academy", "supplier"], needsPlayer: false },
};

interface DocumentRow {
  id: string;
  sha256: string;
  kind: Kind;
  uploaded_by: string;
  player_id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  storage_key: string;
  created_at: string | Date;
  player_academy: string | null;
}

const DOC_SELECT = `
  SELECT d.*, p.academy_address AS player_academy
  FROM documents d LEFT JOIN players p ON p.id = d.player_id`;

/**
 * Documents can hold personal data (guardian consent, identity) so access is narrow: the
 * uploader, the admin, active verifiers (who must review them), the player's academy, and for
 * invoices the academy that raised the matching request. Sponsors see only the hash on-chain.
 */
export async function canAccessDocument(
  db: Db,
  auth: AuthContext,
  doc: DocumentRow,
): Promise<boolean> {
  if (auth.role === "admin" || auth.role === "verifier") return true;
  if (doc.uploaded_by === auth.address) return true;
  if (doc.player_academy !== null && doc.player_academy === auth.address) return true;
  if (doc.kind === "invoice" && auth.role === "academy") {
    const rows = await db.query(
      "SELECT 1 FROM chain_requests WHERE invoice_hash = $1 AND academy = $2 LIMIT 1",
      [doc.sha256, auth.address],
    );
    return rows.length > 0;
  }
  return false;
}

function view(d: DocumentRow) {
  return {
    id: d.id,
    kind: d.kind,
    sha256: d.sha256,
    filename: d.filename,
    contentType: d.content_type,
    sizeBytes: d.size_bytes,
    playerId: d.player_id,
    uploadedBy: d.uploaded_by,
    createdAt: d.created_at,
  };
}

async function loadDocument(db: Db, id: string): Promise<DocumentRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Document");
  const rows = await db.query<DocumentRow>(`${DOC_SELECT} WHERE d.id = $1`, [id]);
  const row = rows[0];
  if (row === undefined) throw notFound("Document");
  return row;
}

function safeFilename(name: string): string {
  const cleaned = name.replace(/[^\w.\- ]+/g, "_").slice(0, 120);
  return cleaned.length > 0 ? cleaned : "document";
}

export function documentRoutes(app: FastifyInstance, { db, store, config }: AppDeps): void {
  /**
   * multipart/form-data: `kind`, optional `playerId`, then `file` (last). Returns the sha256 that
   * goes on-chain as the invoice, consent or evidence hash.
   */
  app.post("/documents", async (req, reply) => {
    const auth = requireAuth(req);
    const fields: Record<string, string> = {};
    let file: { bytes: Buffer; filename: string; mimetype: string } | null = null;

    for await (const part of req.parts()) {
      if (part.type === "field") {
        fields[part.fieldname] = String(part.value);
      } else {
        if (file !== null) throw badRequest("Upload one file at a time.");
        const bytes = await part.toBuffer();
        if (part.file.truncated) {
          throw new HttpError(
            413,
            "too_large",
            `Files are limited to ${config.maxUploadBytes} bytes.`,
          );
        }
        file = { bytes, filename: part.filename, mimetype: part.mimetype };
      }
    }
    if (file === null) throw badRequest("Attach a file in the `file` field.");
    const kind = fields.kind as Kind | undefined;
    if (kind === undefined || !KINDS.includes(kind)) {
      throw badRequest(`kind must be one of: ${KINDS.join(", ")}.`);
    }
    const rule = UPLOAD_RULES[kind];
    if (!rule.roles.includes(auth.role))
      throw forbidden(`Only ${rule.roles.join(" or ")} accounts upload ${kind} documents.`);
    if (!CONTENT_TYPES.has(file.mimetype)) {
      throw badRequest("Upload a PDF or an image (JPEG, PNG, WebP, HEIC).", "unsupported_type");
    }

    let playerId: string | null = null;
    if (fields.playerId !== undefined && fields.playerId !== "") {
      const player = await loadPlayer(db, fields.playerId);
      if (player.academy_address !== auth.address) throw forbidden("Not your player.");
      playerId = player.id;
    } else if (rule.needsPlayer) {
      throw badRequest(`${kind} documents must name a playerId.`);
    }

    const sha256 = sha256Hex(file.bytes);
    const storageKey = randomUUID();
    await store.put(storageKey, file.bytes);
    const rows = await db.query<DocumentRow>(
      `INSERT INTO documents (sha256, kind, uploaded_by, player_id, filename, content_type,
         size_bytes, storage_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *, NULL::text AS player_academy`,
      [
        sha256,
        kind,
        auth.address,
        playerId,
        safeFilename(file.filename),
        file.mimetype,
        file.bytes.length,
        storageKey,
      ],
    );
    const saved = rows[0];
    if (saved === undefined) throw new Error("document insert returned no row");
    reply.status(201);
    return { document: view(saved) };
  });

  /** Documents matching a hash that the caller may open (e.g. the invoice behind a request). */
  app.get<{ Querystring: { sha256?: string } }>("/documents", async (req) => {
    const auth = requireAuth(req);
    const sha = req.query.sha256 ?? "";
    if (!/^[0-9a-f]{64}$/.test(sha)) throw badRequest("sha256 must be 64 hex characters.");
    const rows = await db.query<DocumentRow>(`${DOC_SELECT} WHERE d.sha256 = $1`, [sha]);
    const visible: DocumentRow[] = [];
    for (const r of rows) if (await canAccessDocument(db, auth, r)) visible.push(r);
    return { documents: visible.map(view) };
  });

  app.get<{ Params: { id: string } }>("/documents/:id", async (req) => {
    const auth = requireAuth(req);
    const doc = await loadDocument(db, req.params.id);
    if (!(await canAccessDocument(db, auth, doc))) throw forbidden();
    return { document: view(doc) };
  });

  app.get<{ Params: { id: string } }>("/documents/:id/file", async (req, reply) => {
    const auth = requireAuth(req);
    const doc = await loadDocument(db, req.params.id);
    if (!(await canAccessDocument(db, auth, doc))) throw forbidden();
    const bytes = await store.get(doc.storage_key);
    return reply
      .header("content-type", doc.content_type)
      .header("content-disposition", `attachment; filename="${doc.filename}"`)
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "private, no-store")
      .send(Buffer.from(bytes));
  });
}
