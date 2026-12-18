import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  RECEIPT_EXPORT_SCHEMA,
  exportReceipt,
  unwrapReceipt,
  operationRefsFor,
  closeoutVerdict,
} from "../src/export.mjs";
import { verifyReceipt } from "../src/receipt.mjs";

const receipt = JSON.parse(
  await readFile(new URL("../docs/evidence/receipt.json", import.meta.url), "utf8")
);

test("export envelope carries schema, cutoff, rows, totals and operation refs", () => {
  const envelope = exportReceipt(receipt, "2026-12-19T00:00:00.000Z");
  assert.equal(envelope.schema, RECEIPT_EXPORT_SCHEMA);
  assert.equal(envelope.network, receipt.network);
  assert.equal(envelope.cutoffUnix, receipt.cutoffUnix);
  assert.equal(envelope.totals.fundedStroops, "250000000");
  assert.equal(envelope.operationRefs.funding.hash, receipt.funding.hash);
  assert.deepEqual(
    envelope.operationRefs.claims.map((claim) => [claim.rowId, claim.kind]),
    [["A", "paid"], ["B", "recovered"]]
  );
  assert.equal(unwrapReceipt(envelope), receipt);
  assert.equal(unwrapReceipt(receipt), receipt);
  assert.deepEqual(operationRefsFor(receipt), envelope.operationRefs);
});

test("second person can verify books from the export alone", () => {
  const envelope = JSON.parse(JSON.stringify(exportReceipt(receipt)));
  const unwrapped = unwrapReceipt(envelope);
  assert.equal(verifyReceipt(unwrapped).ok, true);
  const verdict = closeoutVerdict({
    receipt: unwrapped,
    books: verifyReceipt(unwrapped),
    evidence: { status: "verified", problems: [] },
  });
  assert.deepEqual(verdict, { readyToClose: true, decision: "release", blockers: [] });
});

test("verdict names the blocking row for mismatch and missing evidence", () => {
  const mismatch = closeoutVerdict({
    receipt,
    books: { ok: true, problems: [] },
    evidence: {
      status: "mismatch",
      problems: ["row A: funding op amount mismatch: expected 140000000 stroops, got 150000000 stroops"],
    },
  });
  assert.equal(mismatch.decision, "hold");
  assert.equal(mismatch.blockers[0].rowId, "A");
  assert.equal(mismatch.blockers[0].state, "mismatch");

  const missing = closeoutVerdict({
    receipt,
    books: { ok: true, problems: [] },
    evidence: { status: "unverified", problems: ["missing: row B: claim transaction not fetched"] },
  });
  assert.equal(missing.blockers[0].rowId, "B");
  assert.equal(missing.blockers[0].state, "unverified");
});

test("open row blocks closing even when arithmetic is presented as balanced", () => {
  const open = structuredClone(receipt);
  open.rows[1].status = "claimable";
  open.rows[1].claim = null;
  const verdict = closeoutVerdict({
    receipt: open,
    books: { ok: true, problems: [] },
    evidence: { status: "unverified", problems: ["missing: row B is not closed"] },
  });
  assert.equal(verdict.readyToClose, false);
  assert.deepEqual(verdict.blockers, [
    { rowId: "B", state: "open", reason: "Recipient B is still claimable; the round is not closed" },
  ]);
});
