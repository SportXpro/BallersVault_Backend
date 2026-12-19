import { createHmac, timingSafeEqual } from "node:crypto";

/** Minimal HS256 JWT. Only the claims BallersVault issues; alg is fixed, never read from input. */
export interface TokenClaims {
  /** Stellar account (G...). */
  readonly sub: string;
  /** "web" for wallet sessions, "mobile" for paired devices. */
  readonly scope: "web" | "mobile";
  readonly iat: number;
  readonly exp: number;
}

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

function sign(input: string, secret: string): string {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

export function issueToken(
  secret: string,
  sub: string,
  scope: TokenClaims["scope"],
  ttlSeconds: number,
  now = Math.floor(Date.now() / 1000),
): { token: string; claims: TokenClaims } {
  const claims: TokenClaims = { sub, scope, iat: now, exp: now + ttlSeconds };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const input = `${HEADER}.${payload}`;
  return { token: `${input}.${sign(input, secret)}`, claims };
}

export function verifyToken(
  secret: string,
  token: string,
  now = Math.floor(Date.now() / 1000),
): TokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) return null;
  const expected = Buffer.from(sign(`${header}.${payload}`, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null) return null;
  const c = claims as Record<string, unknown>;
  if (
    typeof c.sub !== "string" ||
    (c.scope !== "web" && c.scope !== "mobile") ||
    typeof c.iat !== "number" ||
    typeof c.exp !== "number" ||
    c.exp <= now
  ) {
    return null;
  }
  return { sub: c.sub, scope: c.scope, iat: c.iat, exp: c.exp };
}
