import { Keypair } from "@stellar/stellar-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { issueToken, verifyToken } from "../src/auth/jwt.ts";
import { loadConfig } from "../src/config.ts";
import { bearer, signChallenge, testApp, testConfig } from "./helpers.ts";

const SECRET = testConfig.jwtSecret;

describe("jwt", () => {
  it("round-trips and rejects tampering and expiry", () => {
    const { token } = issueToken(SECRET, "GABC", "web", 60, 1000);
    expect(verifyToken(SECRET, token, 1001)?.sub).toBe("GABC");
    expect(verifyToken(SECRET, token, 1060)).toBeNull();
    expect(verifyToken("x".repeat(40), token, 1001)).toBeNull();
    const [h, p, s] = token.split(".") as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({ sub: "GEVIL", scope: "web", iat: 1, exp: 9e9 }),
    ).toString("base64url");
    expect(verifyToken(SECRET, `${h}.${forged}.${s}`, 1001)).toBeNull();
    expect(verifyToken(SECRET, `${h}.${p}`, 1001)).toBeNull();
  });
});

describe("config", () => {
  it("reports every problem without echoing values", () => {
    let message = "";
    try {
      loadConfig({ JWT_SECRET: "short", SEP10_SIGNING_SECRET: "nope" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("DATABASE_URL is required");
    expect(message).toContain("JWT_SECRET must be at least 32");
    expect(message).toContain("SEP10_SIGNING_SECRET must be");
    expect(message).not.toContain("short");
    expect(message).not.toContain("nope");
  });
});

describe("SEP-10 sign-in", () => {
  let ctx: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    ctx = await testApp();
  });
  afterAll(async () => {
    await ctx.app.close();
    await ctx.db.close();
  });

  it("issues a token for a wallet-signed challenge, once", async () => {
    const wallet = Keypair.random();
    const challenge = await ctx.app.inject({
      url: `/auth/challenge?account=${wallet.publicKey()}`,
    });
    expect(challenge.statusCode).toBe(200);
    const signed = signChallenge(challenge.json<{ transaction: string }>().transaction, wallet);

    const token = await ctx.app.inject({
      method: "POST",
      url: "/auth/token",
      payload: { transaction: signed },
    });
    expect(token.statusCode).toBe(200);
    const body = token.json<{ token: string; account: string }>();
    expect(body.account).toBe(wallet.publicKey());

    const replay = await ctx.app.inject({
      method: "POST",
      url: "/auth/token",
      payload: { transaction: signed },
    });
    expect(replay.statusCode).toBe(409);

    const me = await ctx.app.inject({
      url: "/me",
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(me.json()).toMatchObject({ address: wallet.publicKey(), role: "sponsor", scope: "web" });
  });

  it("rejects a challenge signed by a different key", async () => {
    const wallet = Keypair.random();
    const challenge = await ctx.app.inject({
      url: `/auth/challenge?account=${wallet.publicKey()}`,
    });
    const signed = signChallenge(
      challenge.json<{ transaction: string }>().transaction,
      Keypair.random(),
    );
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/token",
      payload: { transaction: signed },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects malformed accounts", async () => {
    const res = await ctx.app.inject({ url: "/auth/challenge?account=nope" });
    expect(res.statusCode).toBe(400);
  });

  it("pairs a mobile device with a one-time code", async () => {
    const address = Keypair.random().publicKey();
    const created = await ctx.app.inject({
      method: "POST",
      url: "/auth/pairing-codes",
      headers: bearer(address),
    });
    expect(created.statusCode).toBe(200);
    const { code } = created.json<{ code: string }>();

    const paired = await ctx.app.inject({ method: "POST", url: "/auth/pair", payload: { code } });
    expect(paired.statusCode).toBe(200);
    const mobile = paired.json<{ token: string; account: string }>();
    expect(mobile.account).toBe(address);

    const reuse = await ctx.app.inject({ method: "POST", url: "/auth/pair", payload: { code } });
    expect(reuse.statusCode).toBe(401);

    // A mobile session cannot mint further pairing codes.
    const chained = await ctx.app.inject({
      method: "POST",
      url: "/auth/pairing-codes",
      headers: { authorization: `Bearer ${mobile.token}` },
    });
    expect(chained.statusCode).toBe(403);
  });

  it("requires auth for /me", async () => {
    expect((await ctx.app.inject({ url: "/me" })).statusCode).toBe(401);
    const bad = await ctx.app.inject({ url: "/me", headers: { authorization: "Bearer junk" } });
    expect(bad.statusCode).toBe(401);
  });
});
