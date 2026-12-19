import type { FastifyInstance } from "fastify";

import type { Db } from "../db/db.ts";
import { ageBand, ageOn, minorPublicName } from "../domain.ts";
import { commitmentHash, randomSalt } from "../hash.ts";
import { type AuthContext, requireAuth, requireRole } from "../http/context.ts";
import { badRequest, forbidden, notFound } from "../http/errors.ts";
import type { AppDeps } from "../http/server.ts";
import {
  FUND_SELECT,
  type FundRow,
  fundView,
  MILESTONE_SELECT,
  type MilestoneRow,
  milestoneView,
} from "./ledger.ts";

export interface PlayerRow {
  id: string;
  academy_address: string;
  public_name: string;
  position: string;
  region: string;
  bio: string;
  legal_name: string;
  date_of_birth: string | Date;
  is_minor: boolean;
  guardian_name: string | null;
  guardian_contact: string | null;
  guardian_relationship: string | null;
  salt: string;
  profile_hash: string;
  created_at: string | Date;
  chain_player_id: string | null;
  verified_by: string | null;
  has_consent: boolean | null;
  academy_name: string | null;
}

/** Players joined to their on-chain registration (if any) and the academy's display name. */
export const PLAYER_SELECT = `
  SELECT p.*, cp.id::text AS chain_player_id, cp.verified_by, cp.has_consent,
         COALESCE(u.organization, u.display_name) AS academy_name
  FROM players p
  LEFT JOIN chain_players cp ON cp.profile_hash = p.profile_hash AND cp.academy = p.academy_address
  LEFT JOIN bv_users u ON u.address = p.academy_address`;

function dob(row: PlayerRow): Date {
  return row.date_of_birth instanceof Date
    ? row.date_of_birth
    : new Date(`${row.date_of_birth.slice(0, 10)}T00:00:00Z`);
}

/**
 * What anyone may see. For players under 18: first name + initial, an age band, region only.
 * Never the birth date, legal name, guardian, school, town or documents.
 */
export function publicPlayer(row: PlayerRow, now = new Date()) {
  const age = ageOn(dob(row), now);
  const minor = age < 18;
  return {
    id: row.id,
    displayName: minor ? minorPublicName(row.public_name) : row.public_name,
    isMinor: minor,
    ageBand: ageBand(age),
    position: row.position,
    region: row.region,
    bio: row.bio,
    academy: { address: row.academy_address, name: row.academy_name },
    chainPlayerId: row.chain_player_id,
    registeredOnChain: row.chain_player_id !== null,
    verified: row.verified_by !== null,
    guardianConsentRecorded: row.has_consent === true,
  };
}

export function privatePlayer(row: PlayerRow, now = new Date()) {
  return {
    ...publicPlayer(row, now),
    publicName: row.public_name,
    legalName: row.legal_name,
    dateOfBirth: dob(row).toISOString().slice(0, 10),
    registeredAsMinor: row.is_minor,
    guardian:
      row.guardian_name === null
        ? null
        : {
            name: row.guardian_name,
            contact: row.guardian_contact,
            relationship: row.guardian_relationship,
          },
    profileHash: row.profile_hash,
    verifiedBy: row.verified_by,
  };
}

export function profileCommitment(p: {
  academy: string;
  legalName: string;
  dateOfBirth: string;
  guardianName: string | null;
  salt: string;
}): string {
  return commitmentHash({ v: 1, ...p });
}

export async function loadPlayer(db: Db, id: string): Promise<PlayerRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Player");
  const rows = await db.query<PlayerRow>(`${PLAYER_SELECT} WHERE p.id = $1`, [id]);
  const row = rows[0];
  if (row === undefined) throw notFound("Player");
  return row;
}

/** The player's academy, any active verifier, or the admin. */
export function canSeePrivate(auth: AuthContext, row: PlayerRow): boolean {
  return (
    auth.role === "admin" ||
    auth.role === "verifier" ||
    (auth.role === "academy" && auth.address === row.academy_address)
  );
}

const DATE = "^\\d{4}-\\d{2}-\\d{2}$";
const guardianSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "contact", "relationship"],
  properties: {
    name: { type: "string", minLength: 2, maxLength: 120 },
    contact: { type: "string", minLength: 5, maxLength: 120 },
    relationship: { type: "string", minLength: 2, maxLength: 40 },
  },
};

interface CreateBody {
  publicName: string;
  legalName: string;
  dateOfBirth: string;
  position: string;
  region: string;
  bio?: string;
  guardian?: { name: string; contact: string; relationship: string };
}

function parseDob(value: string, now: Date): Date {
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw badRequest("dateOfBirth must be a valid YYYY-MM-DD date.");
  }
  const age = ageOn(d, now);
  if (age < 6 || age > 45) throw badRequest("dateOfBirth gives an implausible age.");
  return d;
}

export function playerRoutes(app: FastifyInstance, { db }: AppDeps): void {
  app.post<{ Body: CreateBody }>(
    "/players",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["publicName", "legalName", "dateOfBirth", "position", "region"],
          properties: {
            publicName: { type: "string", minLength: 2, maxLength: 80 },
            legalName: { type: "string", minLength: 2, maxLength: 120 },
            dateOfBirth: { type: "string", pattern: DATE },
            position: { type: "string", minLength: 2, maxLength: 40 },
            region: { type: "string", minLength: 2, maxLength: 60 },
            bio: { type: "string", maxLength: 1000 },
            guardian: guardianSchema,
          },
        },
      },
    },
    async (req, reply) => {
      const auth = requireRole(req, "academy");
      const b = req.body;
      const now = new Date();
      const birth = parseDob(b.dateOfBirth, now);
      const isMinor = ageOn(birth, now) < 18;
      if (isMinor && b.guardian === undefined) {
        throw badRequest(
          "Players under 18 need a parent or guardian on record.",
          "guardian_required",
        );
      }
      const salt = randomSalt();
      const profileHash = profileCommitment({
        academy: auth.address,
        legalName: b.legalName,
        dateOfBirth: b.dateOfBirth,
        guardianName: b.guardian?.name ?? null,
        salt,
      });
      const rows = await db.query<{ id: string }>(
        `INSERT INTO players (academy_address, public_name, position, region, bio, legal_name,
           date_of_birth, is_minor, guardian_name, guardian_contact, guardian_relationship, salt,
           profile_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [
          auth.address,
          b.publicName,
          b.position,
          b.region,
          b.bio ?? "",
          b.legalName,
          b.dateOfBirth,
          isMinor,
          b.guardian?.name ?? null,
          b.guardian?.contact ?? null,
          b.guardian?.relationship ?? null,
          salt,
          profileHash,
        ],
      );
      reply.status(201);
      // The academy now calls register_player(profileHash, isMinor) on-chain.
      return { id: rows[0]?.id, profileHash, isMinor };
    },
  );

  app.patch<{ Params: { id: string }; Body: Partial<CreateBody> }>(
    "/players/:id",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            publicName: { type: "string", minLength: 2, maxLength: 80 },
            legalName: { type: "string", minLength: 2, maxLength: 120 },
            dateOfBirth: { type: "string", pattern: DATE },
            position: { type: "string", minLength: 2, maxLength: 40 },
            region: { type: "string", minLength: 2, maxLength: 60 },
            bio: { type: "string", maxLength: 1000 },
            guardian: guardianSchema,
          },
        },
      },
    },
    async (req) => {
      const auth = requireRole(req, "academy");
      const row = await loadPlayer(db, req.params.id);
      if (row.academy_address !== auth.address) throw forbidden("Not your player.");
      const b = req.body;
      const identityChanged =
        b.legalName !== undefined || b.dateOfBirth !== undefined || b.guardian !== undefined;

      const now = new Date();
      const dateOfBirth = b.dateOfBirth ?? dob(row).toISOString().slice(0, 10);
      const isMinor = ageOn(parseDob(dateOfBirth, now), now) < 18;
      const guardian =
        b.guardian ??
        (row.guardian_name === null
          ? undefined
          : {
              name: row.guardian_name,
              contact: row.guardian_contact ?? "",
              relationship: row.guardian_relationship ?? "",
            });
      if (isMinor && guardian === undefined) {
        throw badRequest(
          "Players under 18 need a parent or guardian on record.",
          "guardian_required",
        );
      }
      const salt = identityChanged ? randomSalt() : row.salt;
      const legalName = b.legalName ?? row.legal_name;
      const profileHash = identityChanged
        ? profileCommitment({
            academy: auth.address,
            legalName,
            dateOfBirth,
            guardianName: guardian?.name ?? null,
            salt,
          })
        : row.profile_hash;

      await db.query(
        `UPDATE players SET public_name = $2, position = $3, region = $4, bio = $5, legal_name = $6,
           date_of_birth = $7, is_minor = $8, guardian_name = $9, guardian_contact = $10,
           guardian_relationship = $11, salt = $12, profile_hash = $13, updated_at = now()
         WHERE id = $1`,
        [
          row.id,
          b.publicName ?? row.public_name,
          b.position ?? row.position,
          b.region ?? row.region,
          b.bio ?? row.bio,
          legalName,
          dateOfBirth,
          isMinor,
          guardian?.name ?? null,
          guardian?.contact ?? null,
          guardian?.relationship ?? null,
          salt,
          profileHash,
        ],
      );
      // Identity changes void on-chain verification: the academy must call
      // update_player_profile(chainPlayerId, profileHash, isMinor) and get re-verified.
      return { id: row.id, profileHash, isMinor, requiresChainUpdate: identityChanged };
    },
  );

  app.get<{ Querystring: { region?: string; position?: string; q?: string } }>(
    "/players",
    async (req) => {
      const { region, position, q } = req.query;
      const rows = await db.query<PlayerRow>(
        `${PLAYER_SELECT}
         WHERE cp.id IS NOT NULL AND cp.verified_by IS NOT NULL
           AND ($1::text IS NULL OR p.region ILIKE $1)
           AND ($2::text IS NULL OR p.position ILIKE $2)
           AND ($3::text IS NULL OR p.public_name ILIKE '%' || $3 || '%')
         ORDER BY p.created_at DESC LIMIT 200`,
        [region ?? null, position ?? null, q ?? null],
      );
      return { players: rows.map((r) => publicPlayer(r)) };
    },
  );

  app.get<{ Params: { id: string } }>("/players/:id", async (req) => {
    const row = await loadPlayer(db, req.params.id);
    const player = publicPlayer(row);
    const chainId = row.chain_player_id;
    if (chainId === null) return { player, funds: [], milestones: [] };
    const [funds, milestones] = await Promise.all([
      db.query<FundRow>(`${FUND_SELECT} WHERE f.player_id = $1 ORDER BY f.id DESC`, [chainId]),
      // Only independently verified milestones are public.
      db.query<MilestoneRow>(
        `${MILESTONE_SELECT} WHERE player_id = $1 AND status = 1 ORDER BY id DESC`,
        [chainId],
      ),
    ]);
    return { player, funds: funds.map(fundView), milestones: milestones.map(milestoneView) };
  });

  app.get<{ Params: { id: string } }>("/players/:id/private", async (req) => {
    const auth = requireAuth(req);
    const row = await loadPlayer(db, req.params.id);
    if (!canSeePrivate(auth, row))
      throw forbidden("Only the academy, verifiers and the admin can see this.");
    const documents = await db.query(
      `SELECT id, kind, sha256, filename, content_type AS "contentType", size_bytes AS "sizeBytes",
              created_at AS "createdAt"
       FROM documents WHERE player_id = $1 ORDER BY created_at DESC`,
      [row.id],
    );
    return { player: privatePlayer(row), documents };
  });
}
