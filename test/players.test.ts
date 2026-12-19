import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ageBand, minorPublicName } from "../src/domain.ts";
import { account, bearer, event, H, ingest, nextLedger, sc, testApp } from "./helpers.ts";

const ADMIN = account();
const ACADEMY = account();
const OTHER_ACADEMY = account();
const VERIFIER = account();
const SPONSOR = account();

function minorDob(): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - 15);
  return d.toISOString().slice(0, 10);
}

describe("privacy helpers", () => {
  it("reduces minors to first name + initial and a coarse band", () => {
    expect(minorPublicName("Chinedu Emeka Okafor")).toBe("Chinedu O.");
    expect(minorPublicName("Tobi")).toBe("Tobi");
    expect(ageBand(15)).toBe("U17");
    expect(ageBand(22)).toBe("Senior");
  });
});

describe("players", () => {
  let ctx: Awaited<ReturnType<typeof testApp>>;
  beforeAll(async () => {
    ctx = await testApp();
    nextLedger();
    await ingest(
      ctx.db,
      event("init", [], {
        admin: sc.addr(ADMIN),
        token: sc.addr("CUSDC"),
        verifier_threshold: sc.u32(2),
        dispute_window_secs: sc.u64(86400),
      }),
      event("role_set", [sc.addr(ACADEMY)], {
        role: sc.u32(1),
        categories: sc.u32(0),
        active: sc.bool(true),
        metadata_hash: sc.bytes(H(1)),
      }),
      event("role_set", [sc.addr(OTHER_ACADEMY)], {
        role: sc.u32(1),
        categories: sc.u32(0),
        active: sc.bool(true),
        metadata_hash: sc.bytes(H(2)),
      }),
      event("role_set", [sc.addr(VERIFIER)], {
        role: sc.u32(3),
        categories: sc.u32(0),
        active: sc.bool(true),
        metadata_hash: sc.bytes(H(3)),
      }),
    );
  });
  afterAll(async () => {
    await ctx.app.close();
    await ctx.db.close();
  });

  const minor = {
    publicName: "Chinedu Okafor",
    legalName: "Chinedu Emeka Okafor",
    dateOfBirth: minorDob(),
    position: "Striker",
    region: "Plateau",
  };

  it("only academies create players, and minors need a guardian", async () => {
    const asSponsor = await ctx.app.inject({
      method: "POST",
      url: "/players",
      headers: bearer(SPONSOR),
      payload: minor,
    });
    expect(asSponsor.statusCode).toBe(403);

    const noGuardian = await ctx.app.inject({
      method: "POST",
      url: "/players",
      headers: bearer(ACADEMY),
      payload: minor,
    });
    expect(noGuardian.statusCode).toBe(400);
    expect(noGuardian.json()).toMatchObject({ error: "guardian_required" });
  });

  it("keeps identity private and serves a redacted public profile once verified on-chain", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: "/players",
      headers: bearer(ACADEMY),
      payload: {
        ...minor,
        guardian: { name: "Grace Okafor", contact: "+2348000000000", relationship: "Mother" },
      },
    });
    expect(created.statusCode).toBe(201);
    const { id, profileHash, isMinor } = created.json<{
      id: string;
      profileHash: string;
      isMinor: boolean;
    }>();
    expect(isMinor).toBe(true);
    expect(profileHash).toMatch(/^[0-9a-f]{64}$/);

    // Not listed until registered and verified on-chain.
    expect(
      (await ctx.app.inject({ url: "/players" })).json<{ players: unknown[] }>().players,
    ).toHaveLength(0);

    nextLedger();
    await ingest(
      ctx.db,
      event("player", [sc.u64(1)], {
        academy: sc.addr(ACADEMY),
        profile_hash: sc.bytes(profileHash),
        is_minor: sc.bool(true),
      }),
      event("player_ok", [sc.u64(1)], { verifier: sc.addr(VERIFIER), has_consent: sc.bool(true) }),
    );

    const list = (await ctx.app.inject({ url: "/players" })).json<{
      players: Record<string, unknown>[];
    }>();
    expect(list.players).toHaveLength(1);
    const pub = (await ctx.app.inject({ url: `/players/${id}` })).json<{
      player: Record<string, unknown>;
    }>();
    expect(pub.player).toMatchObject({
      displayName: "Chinedu O.",
      isMinor: true,
      ageBand: "U17",
      region: "Plateau",
      chainPlayerId: "1",
      verified: true,
      guardianConsentRecorded: true,
    });
    const raw = JSON.stringify(pub);
    expect(raw).not.toContain("Emeka");
    expect(raw).not.toContain(minor.dateOfBirth);
    expect(raw).not.toContain("Grace");
    expect(raw).not.toContain("+234");

    const asSponsor = await ctx.app.inject({
      url: `/players/${id}/private`,
      headers: bearer(SPONSOR),
    });
    expect(asSponsor.statusCode).toBe(403);
    const asOther = await ctx.app.inject({
      url: `/players/${id}/private`,
      headers: bearer(OTHER_ACADEMY),
    });
    expect(asOther.statusCode).toBe(403);
    const asVerifier = await ctx.app.inject({
      url: `/players/${id}/private`,
      headers: bearer(VERIFIER),
    });
    expect(asVerifier.statusCode).toBe(200);
    expect(asVerifier.json()).toMatchObject({ player: { legalName: "Chinedu Emeka Okafor" } });
  });

  it("identity edits rotate the commitment and require a chain update", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: "/players",
      headers: bearer(ACADEMY),
      payload: {
        ...minor,
        publicName: "Ada Musa",
        legalName: "Ada Musa",
        guardian: { name: "Bala Musa", contact: "+2348111111111", relationship: "Father" },
      },
    });
    const { id, profileHash } = created.json<{ id: string; profileHash: string }>();
    const cosmetic = await ctx.app.inject({
      method: "PATCH",
      url: `/players/${id}`,
      headers: bearer(ACADEMY),
      payload: { position: "Midfielder" },
    });
    expect(cosmetic.json()).toMatchObject({ profileHash, requiresChainUpdate: false });
    const identity = await ctx.app.inject({
      method: "PATCH",
      url: `/players/${id}`,
      headers: bearer(ACADEMY),
      payload: { legalName: "Ada B. Musa" },
    });
    const after = identity.json<{ profileHash: string; requiresChainUpdate: boolean }>();
    expect(after.requiresChainUpdate).toBe(true);
    expect(after.profileHash).not.toBe(profileHash);
    const foreign = await ctx.app.inject({
      method: "PATCH",
      url: `/players/${id}`,
      headers: bearer(OTHER_ACADEMY),
      payload: { position: "Keeper" },
    });
    expect(foreign.statusCode).toBe(403);
  });
});
