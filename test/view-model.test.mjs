import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { reconcileView, parseXlmToStroops, formatXlm } from "../src/view-model.mjs";

const receipt = JSON.parse(
  await readFile(new URL("../docs/evidence/receipt.json", import.meta.url), "utf8")
);
const funded = BigInt(receipt.totals.fundedStroops);
const baseRows = () =>
  receipt.rows.map((r) => ({
    id: r.id,
    label: r.label,
    recipient: r.recipient,
    amount: r.amount,
    status: r.status,
    claim: r.claim,
  }));

test("reference receipt reconciles in the operator view model", () => {
  const result = reconcileView({ rows: baseRows(), fundedStroops: funded, treasury: receipt.treasury });
  assert.equal(result.ok, true);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.totalsXlm, { funded: "25", paid: "15", recovered: "10", outstanding: "0" });
});

test("tampering with a row amount breaks reconciliation", () => {
  const rows = baseRows();
  rows[0].amount = "14";
  const result = reconcileView({ rows, fundedStroops: funded, treasury: receipt.treasury });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /add up to 24 XLM, but 25 XLM was funded/);
});

test("inflating a row amount breaks reconciliation the other way", () => {
  const rows = baseRows();
  rows[1].amount = "11";
  const result = reconcileView({ rows, fundedStroops: funded, treasury: receipt.treasury });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /add up to 26 XLM/);
});

test("flipping paid to recovered fails on claimant, not just totals", () => {
  const rows = baseRows();
  rows[0].status = "recovered"; // totals still add to 25
  const result = reconcileView({ rows, fundedStroops: funded, treasury: receipt.treasury });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /claimant is not the treasury/);
});

test("flipping recovered to paid fails on claimant", () => {
  const rows = baseRows();
  rows[1].status = "paid";
  const result = reconcileView({ rows, fundedStroops: funded, treasury: receipt.treasury });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /claimant is not the recipient/);
});

test("claimable or unverified rows leave the batch open", () => {
  for (const status of ["claimable", "unverified"]) {
    const rows = baseRows();
    rows[1].status = status;
    const result = reconcileView({ rows, fundedStroops: funded, treasury: receipt.treasury });
    assert.equal(result.ok, false, status);
    assert.equal(result.totalsXlm.outstanding, "10");
  }
});

test("invalid amounts are rejected, never silently zeroed", () => {
  for (const amount of ["", "abc", "-5", "1.00000001", "1,000"]) {
    const rows = baseRows();
    rows[0].amount = amount;
    const result = reconcileView({ rows, fundedStroops: funded, treasury: receipt.treasury });
    assert.equal(result.ok, false, JSON.stringify(amount));
    assert.match(result.problems.join(" "), /not a positive XLM amount/);
  }
});

test("amount parsing is exact at stroop precision", () => {
  assert.equal(parseXlmToStroops("0.0000001"), 1n);
  assert.equal(parseXlmToStroops("15"), 150_000_000n);
  assert.equal(parseXlmToStroops("1.00000001"), null);
  assert.equal(formatXlm(600n), "0.00006");
  assert.equal(formatXlm(-10_000_000n), "-1");
});

test("embedded page data matches the evidence receipt", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const mustContain = [
    receipt.funding.hash,
    receipt.treasury,
    receipt.cutoff,
    receipt.totals.fundedStroops,
    receipt.totals.feesStroops,
    ...receipt.rows.flatMap((r) => [r.recipient, r.balanceId, r.claim.hash, r.claim.claimant]),
  ];
  for (const value of mustContain) {
    assert.ok(html.includes(value), `public/index.html is missing ${value}`);
  }
  // Single file: no external scripts, styles, fonts, or images.
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /<link[^>]+href=/);
  assert.doesNotMatch(html, /<img[^>]+src=/);
  assert.doesNotMatch(html, /@import|url\(https?:/);
});

test("page separates books balance from testnet evidence, fee labelled with setup", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /Books balance/);
  assert.match(html, /Testnet evidence: Unverified/);
  assert.match(html, /Testnet evidence verified/);
  assert.match(html, /calculated demo fee, including setup/i);
  assert.doesNotMatch(html, />Reconciled</);
});
