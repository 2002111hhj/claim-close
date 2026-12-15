import test from "node:test";
import assert from "node:assert/strict";
import { buildReceipt, verifyReceipt } from "../src/receipt.mjs";

const base = {
  runId: "test",
  network: "Test SDF Network ; September 2015",
  horizonUrl: "https://horizon-testnet.stellar.org",
  cutoffUnix: 1800000000,
  treasury: "GTREASURY",
  rows: [
    { id: "A", label: "Recipient A", recipient: "GA", amount: "15", balanceId: "balA" },
    { id: "B", label: "Recipient B", recipient: "GB", amount: "10", balanceId: "balB" },
  ],
  funding: { hash: "fundhash", ledger: 100 },
  feesStroops: 500n,
};

test("full closeout reconciles 25 = 15 paid + 10 recovered, fees separate", () => {
  const r = buildReceipt({
    ...base,
    claims: [
      { balanceId: "balA", claimant: "GA", hash: "h1", ledger: 101, kind: "paid" },
      { balanceId: "balB", claimant: "GTREASURY", hash: "h2", ledger: 102, kind: "recovered" },
    ],
  });
  assert.equal(r.totalsXlm.funded, "25");
  assert.equal(r.totalsXlm.paid, "15");
  assert.equal(r.totalsXlm.recovered, "10");
  assert.equal(r.totalsXlm.outstanding, "0");
  assert.equal(r.totalsXlm.fees, "0.00005");
  assert.equal(r.reconciled, true);
  assert.deepEqual(verifyReceipt(r), { ok: true, problems: [] });
});

test("mismatched claimant does not mark a row paid", () => {
  const r = buildReceipt({
    ...base,
    claims: [{ balanceId: "balA", claimant: "GATTACKER", hash: "h1", ledger: 101, kind: "paid" }],
  });
  assert.equal(r.rows[0].status, "claimable");
  assert.equal(r.rejectedClaims.length, 1);
  assert.equal(r.rejectedClaims[0].reason, "claimant mismatch");
  assert.equal(r.reconciled, false);
});

test("unknown balanceId and duplicate claims are rejected", () => {
  const r = buildReceipt({
    ...base,
    claims: [
      { balanceId: "nope", claimant: "GA", hash: "h0", ledger: 101, kind: "paid" },
      { balanceId: "balA", claimant: "GA", hash: "h1", ledger: 101, kind: "paid" },
      { balanceId: "balA", claimant: "GA", hash: "h1b", ledger: 102, kind: "paid" },
    ],
  });
  assert.equal(r.rows[0].status, "paid");
  assert.equal(r.rejectedClaims.length, 2);
});

test("without funding rows are unverified and funded is zero", () => {
  const r = buildReceipt({ ...base, funding: null, claims: [] });
  assert.equal(r.rows[0].status, "unverified");
  assert.equal(r.totals.fundedStroops, "0");
  assert.equal(r.reconciled, false);
});
