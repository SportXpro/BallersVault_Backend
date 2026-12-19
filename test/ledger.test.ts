import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { account, bearer, event, H, ingest, nextLedger, sc, testApp } from "./helpers.ts";

const ADMIN = account();
const ACADEMY = account();
const SUPPLIER = account();
const V1 = account();
const V2 = account();
const EARLY = account();
const LATE = account();
const USDC = 10_000_000n;

const role = (who: string, r: number, categories = 0) =>
  event("role_set", [sc.addr(who)], {
    role: sc.u32(r),
    categories: sc.u32(categories),
    active: sc.bool(true),
    metadata_hash: sc.bytes(H(9)),
  });

const status = (id: number, s: number, actor: string, releasableAt = 0) =>
  event("request_status", [sc.u64(id)], {
    status: sc.u32(s),
    releasable_at: sc.u64(releasableAt),
    actor: sc.addr(actor),
  });

describe("indexed sponsorship ledger", () => {
  let ctx: Awaited<ReturnType<typeof testApp>>;

  beforeAll(async () => {
    ctx = await testApp();
    // A boots fund: EARLY gives 60, two purchases of 30 and 20 are released; LATE gives 40
    // between them; a third request is rejected after a dispute.
    nextLedger();
    await ingest(
      ctx.db,
      event("init", [], {
        admin: sc.addr(ADMIN),
        token: sc.addr("CUSDC"),
        verifier_threshold: sc.u32(2),
        dispute_window_secs: sc.u64(86400),
      }),
      role(ACADEMY, 1),
      role(SUPPLIER, 2, 0b1),
      role(V1, 3),
      role(V2, 3),
      event("player", [sc.u64(1)], {
        academy: sc.addr(ACADEMY),
        profile_hash: sc.bytes(H(5)),
        is_minor: sc.bool(false),
      }),
      event("player_ok", [sc.u64(1)], { verifier: sc.addr(V1), has_consent: sc.bool(false) }),
      event("fund", [sc.u64(1)], {
        player_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        category: sc.u32(0),
        target: sc.i128(100n * USDC),
        metadata_hash: sc.bytes(H(6)),
      }),
      event("contribute", [sc.u64(1), sc.addr(EARLY)], {
        amount: sc.i128(60n * USDC),
        fund_raised: sc.i128(60n * USDC),
      }),
    );
    nextLedger();
    await ingest(
      ctx.db,
      event("request", [sc.u64(1)], {
        fund_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        supplier: sc.addr(SUPPLIER),
        amount: sc.i128(30n * USDC),
        units: sc.u32(1),
        details_hash: sc.bytes(H(7)),
      }),
      event("invoice", [sc.u64(1)], { supplier: sc.addr(SUPPLIER), invoice_hash: sc.bytes(H(8)) }),
      status(1, 1, SUPPLIER),
      event("approve", [sc.u64(1)], { verifier: sc.addr(V1), approvals: sc.u32(1) }),
      event("approve", [sc.u64(1)], { verifier: sc.addr(V2), approvals: sc.u32(2) }),
      status(1, 2, V2, 2_000_000),
      event("released", [sc.u64(1)], {
        fund_id: sc.u64(1),
        supplier: sc.addr(SUPPLIER),
        amount: sc.i128(30n * USDC),
        invoice_hash: sc.bytes(H(8)),
      }),
      status(1, 4, "CVAULT", 2_000_000),
    );
    nextLedger();
    await ingest(
      ctx.db,
      event("contribute", [sc.u64(1), sc.addr(LATE)], {
        amount: sc.i128(40n * USDC),
        fund_raised: sc.i128(100n * USDC),
      }),
      event("request", [sc.u64(2)], {
        fund_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        supplier: sc.addr(SUPPLIER),
        amount: sc.i128(20n * USDC),
        units: sc.u32(1),
        details_hash: sc.bytes(H(7)),
      }),
      status(2, 4, "CVAULT", 2_100_000),
      event("request", [sc.u64(3)], {
        fund_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        supplier: sc.addr(SUPPLIER),
        amount: sc.i128(25n * USDC),
        units: sc.u32(1),
        details_hash: sc.bytes(H(7)),
      }),
      status(3, 2, V1, 2_200_000),
      event("dispute", [sc.u64(1)], {
        request_id: sc.u64(3),
        opened_by: sc.addr(EARLY),
        reason_hash: sc.bytes(H(10)),
      }),
      status(3, 3, EARLY, 2_200_000),
      event("dispute_resolved", [sc.u64(1)], {
        request_id: sc.u64(3),
        upheld: sc.bool(true),
        resolution_hash: sc.bytes(H(11)),
      }),
      status(3, 5, ADMIN, 2_200_000),
      event("milestone", [sc.u64(1)], {
        player_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        kind: sc.u32(2),
        evidence_hash: sc.bytes(H(12)),
      }),
      event("milestone_decided", [sc.u64(1)], { verifier: sc.addr(V2), status: sc.u32(1) }),
    );
  });

  afterAll(async () => {
    await ctx.app.close();
    await ctx.db.close();
  });

  it("mirrors fund accounting exactly", async () => {
    const res = await ctx.app.inject({ url: "/funds/1" });
    expect(res.statusCode).toBe(200);
    const { fund, requests, contributions } = res.json<{
      fund: Record<string, unknown>;
      requests: { id: string; status: string }[];
      contributions: unknown[];
    }>();
    expect(fund).toMatchObject({
      category: "equipment",
      status: "open",
      raised: String(100n * USDC),
      released: String(50n * USDC),
      committed: "0",
      available: String(50n * USDC),
      sponsorCount: 2,
    });
    expect(contributions).toHaveLength(2);
    expect(Object.fromEntries(requests.map((r) => [r.id, r.status]))).toEqual({
      "1": "released",
      "2": "released",
      "3": "rejected",
    });
  });

  it("is idempotent when the same event is applied twice", async () => {
    nextLedger();
    const dup = event("contribute", [sc.u64(1), sc.addr(EARLY)], {
      amount: sc.i128(1n),
      fund_raised: sc.i128(100n * USDC + 1n),
    });
    await ingest(ctx.db, dup);
    await ingest(ctx.db, dup);
    const fund = (await ctx.app.inject({ url: "/funds/1" })).json<{
      contributions: { sponsor: string; amount: string }[];
    }>();
    const early = fund.contributions.find((c) => c.sponsor === EARLY);
    expect(early?.amount).toBe(String(60n * USDC + 1n));
  });

  it("credits passports only for releases after the sponsor joined", async () => {
    const early = (await ctx.app.inject({ url: `/passports/${EARLY}` })).json<
      Record<string, unknown>
    >();
    const late = (await ctx.app.inject({ url: `/passports/${LATE}` })).json<
      Record<string, unknown>
    >();
    expect(early).toMatchObject({
      playersSupported: 1,
      fundsSupported: 1,
      equipmentPurchasesVerified: 2,
    });
    expect(late).toMatchObject({ playersSupported: 1, equipmentPurchasesVerified: 1 });
    expect((late.receipts as { requestId: string }[]).map((r) => r.requestId)).toEqual(["2"]);
    expect((await ctx.app.inject({ url: "/passports/not-an-address" })).statusCode).toBe(400);
  });

  it("serves request detail with approvals and disputes", async () => {
    const r1 = (await ctx.app.inject({ url: "/requests/1" })).json<{
      request: Record<string, unknown>;
      approvals: unknown[];
    }>();
    expect(r1.request).toMatchObject({ status: "released", invoiceHash: H(8), approvals: 2 });
    expect(r1.approvals).toHaveLength(2);
    const r3 = (await ctx.app.inject({ url: "/requests/3" })).json<{
      disputes: Record<string, unknown>[];
    }>();
    expect(r3.disputes[0]).toMatchObject({ resolved: true, upheld: true, openedBy: EARLY });
  });

  it("exposes verified milestones, stats, activity and the directory", async () => {
    const ms = (await ctx.app.inject({ url: "/milestones?status=verified" })).json<{
      milestones: Record<string, unknown>[];
    }>();
    expect(ms.milestones[0]).toMatchObject({
      kind: "professional_trial",
      status: "verified",
      verifier: V2,
    });
    const stats = (await ctx.app.inject({ url: "/stats" })).json<Record<string, unknown>>();
    expect(stats).toMatchObject({
      verifiedPurchases: 2,
      verifiedMilestones: 1,
      sponsors: 2,
      verifiedPlayers: 1,
    });
    const activity = (await ctx.app.inject({ url: "/activity" })).json<{
      events: { name: string }[];
    }>();
    expect(activity.events.length).toBeGreaterThan(10);
    const dir = (await ctx.app.inject({ url: "/directory?role=supplier" })).json<{
      entries: Record<string, unknown>[];
    }>();
    expect(dir.entries).toEqual([
      expect.objectContaining({ address: SUPPLIER, categories: ["equipment"] }),
    ]);
    expect((await ctx.app.inject({ url: "/funds?category=boots" })).statusCode).toBe(400);
  });

  it("gives each role its own work queue", async () => {
    expect(
      (await ctx.app.inject({ url: "/verifier/queue", headers: bearer(ACADEMY) })).statusCode,
    ).toBe(403);
    const sup = (
      await ctx.app.inject({ url: "/supplier/requests", headers: bearer(SUPPLIER) })
    ).json<{ requests: unknown[] }>();
    expect(sup.requests).toHaveLength(3);
    const admin = await ctx.app.inject({ url: "/admin/overview", headers: bearer(ADMIN) });
    expect(admin.json()).toMatchObject({
      config: { verifierThreshold: 2, disputeWindowSecs: 86400 },
    });
    const me = (await ctx.app.inject({ url: "/me", headers: bearer(V1) })).json<{ role: string }>();
    expect(me.role).toBe("verifier");
  });

  it("drops a revoked role immediately", async () => {
    nextLedger();
    await ingest(
      ctx.db,
      event("role_set", [sc.addr(V2)], {
        role: sc.u32(3),
        categories: sc.u32(0),
        active: sc.bool(false),
        metadata_hash: sc.bytes(H(9)),
      }),
    );
    const me = (await ctx.app.inject({ url: "/me", headers: bearer(V2) })).json<{ role: string }>();
    expect(me.role).toBe("sponsor");
  });
});
