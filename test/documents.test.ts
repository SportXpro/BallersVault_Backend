import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { account, bearer, event, H, ingest, nextLedger, sc, testApp } from "./helpers.ts";

const ACADEMY = account();
const SUPPLIER = account();
const VERIFIER = account();
const SPONSOR = account();

function multipart(
  fields: Record<string, string>,
  file: { name: string; type: string; bytes: Buffer },
) {
  const boundary = "----bvtest";
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
    file.bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    payload: Buffer.concat(parts),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

describe("documents", () => {
  let ctx: Awaited<ReturnType<typeof testApp>>;
  const invoice = Buffer.from("%PDF-1.4 invoice: 1 pair of boots, 80 USDC");
  const sha = createHash("sha256").update(invoice).digest("hex");

  beforeAll(async () => {
    ctx = await testApp();
    nextLedger();
    const role = (who: string, r: number, c = 0) =>
      event("role_set", [sc.addr(who)], {
        role: sc.u32(r),
        categories: sc.u32(c),
        active: sc.bool(true),
        metadata_hash: sc.bytes(H(1)),
      });
    await ingest(ctx.db, role(ACADEMY, 1), role(SUPPLIER, 2, 1), role(VERIFIER, 3));
  });
  afterAll(async () => {
    await ctx.app.close();
    await ctx.db.close();
  });

  let docId = "";

  it("lets a supplier upload an invoice and returns its sha256", async () => {
    const body = multipart(
      { kind: "invoice" },
      { name: "inv.pdf", type: "application/pdf", bytes: invoice },
    );
    const res = await ctx.app.inject({
      method: "POST",
      url: "/documents",
      headers: { ...body.headers, ...bearer(SUPPLIER) },
      payload: body.payload,
    });
    expect(res.statusCode).toBe(201);
    const doc = res.json<{ document: { id: string; sha256: string } }>().document;
    expect(doc.sha256).toBe(sha);
    docId = doc.id;
  });

  it("enforces upload roles and file types", async () => {
    const asSponsor = multipart(
      { kind: "invoice" },
      { name: "inv.pdf", type: "application/pdf", bytes: invoice },
    );
    const r1 = await ctx.app.inject({
      method: "POST",
      url: "/documents",
      headers: { ...asSponsor.headers, ...bearer(SPONSOR) },
      payload: asSponsor.payload,
    });
    expect(r1.statusCode).toBe(403);
    const html = multipart(
      { kind: "invoice" },
      { name: "x.html", type: "text/html", bytes: Buffer.from("<script>") },
    );
    const r2 = await ctx.app.inject({
      method: "POST",
      url: "/documents",
      headers: { ...html.headers, ...bearer(SUPPLIER) },
      payload: html.payload,
    });
    expect(r2.statusCode).toBe(400);
    const consent = multipart(
      { kind: "guardian_consent" },
      { name: "c.pdf", type: "application/pdf", bytes: invoice },
    );
    const r3 = await ctx.app.inject({
      method: "POST",
      url: "/documents",
      headers: { ...consent.headers, ...bearer(ACADEMY) },
      payload: consent.payload,
    });
    expect(r3.statusCode).toBe(400); // must name a player
  });

  it("restricts downloads to the parties who need them", async () => {
    const url = `/documents/${docId}/file`;
    expect((await ctx.app.inject({ url })).statusCode).toBe(401);
    expect((await ctx.app.inject({ url, headers: bearer(SPONSOR) })).statusCode).toBe(403);
    // The academy can read it only once a request of theirs references the invoice hash.
    expect((await ctx.app.inject({ url, headers: bearer(ACADEMY) })).statusCode).toBe(403);
    nextLedger();
    await ingest(
      ctx.db,
      event("fund", [sc.u64(1)], {
        player_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        category: sc.u32(0),
        target: sc.i128(1000),
        metadata_hash: sc.bytes(H(2)),
      }),
      event("request", [sc.u64(1)], {
        fund_id: sc.u64(1),
        academy: sc.addr(ACADEMY),
        supplier: sc.addr(SUPPLIER),
        amount: sc.i128(10),
        units: sc.u32(1),
        details_hash: sc.bytes(H(3)),
      }),
      event("invoice", [sc.u64(1)], { supplier: sc.addr(SUPPLIER), invoice_hash: sc.bytes(sha) }),
    );
    const asAcademy = await ctx.app.inject({ url, headers: bearer(ACADEMY) });
    expect(asAcademy.statusCode).toBe(200);
    expect(asAcademy.headers["x-content-type-options"]).toBe("nosniff");
    expect(asAcademy.rawPayload.equals(invoice)).toBe(true);
    expect((await ctx.app.inject({ url, headers: bearer(VERIFIER) })).statusCode).toBe(200);

    const bySha = await ctx.app.inject({
      url: `/documents?sha256=${sha}`,
      headers: bearer(VERIFIER),
    });
    expect(bySha.json<{ documents: unknown[] }>().documents).toHaveLength(1);
  });

  it("stores public commitments and checks role per kind", async () => {
    const asSponsor = await ctx.app.inject({
      method: "POST",
      url: "/commitments/fund_metadata",
      headers: bearer(SPONSOR),
      payload: { title: "Boots", story: "A pair of boots for training." },
    });
    expect(asSponsor.statusCode).toBe(403);
    const ok = await ctx.app.inject({
      method: "POST",
      url: "/commitments/fund_metadata",
      headers: bearer(ACADEMY),
      payload: { title: "Boots for Chinedu", story: "Firm-ground boots for the new season." },
    });
    expect(ok.statusCode).toBe(201);
    const { hash } = ok.json<{ hash: string }>();
    const read = await ctx.app.inject({ url: `/commitments/${hash}` });
    expect(read.json()).toMatchObject({
      kind: "fund_metadata",
      body: { title: "Boots for Chinedu" },
    });
    const reason = await ctx.app.inject({
      method: "POST",
      url: "/commitments/dispute_reason",
      headers: bearer(SPONSOR),
      payload: { reason: "The invoice total does not match the supplier's price list." },
    });
    expect(reason.statusCode).toBe(201);
  });
});
