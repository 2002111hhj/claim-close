// Verify a receipt in two separate steps and report both, never merged:
//   1. Books balance  — the receipt's own arithmetic closes.
//   2. Testnet evidence verified — funding and claim operations fetched
//      from Horizon match the receipt (network, balance IDs, claimants,
//      asset/amount, ledger close time vs cutoff). Missing evidence is
//      Unverified, contradicting evidence is a mismatch; neither passes.
//
// Usage: npm run verify [-- path/to/receipt.json]
// Default receipt: docs/evidence/receipt.json. Exit 0 only if both pass.
import { readFile } from "node:fs/promises";
import { verifyReceipt } from "../src/receipt.mjs";
import { fetchEvidence, verifyEvidence } from "../src/evidence.mjs";

const path = process.argv[2] || "docs/evidence/receipt.json";
const receipt = JSON.parse(await readFile(path, "utf8"));

const books = verifyReceipt(receipt);
const booksBalance = Boolean(receipt.booksBalance ?? receipt.reconciled) && books.ok;
console.log(`Books balance: ${booksBalance ? "yes" : "NO"}`);
for (const p of books.problems) console.log(`  - ${p}`);

const fetched = await fetchEvidence(receipt, { attempts: 3 });
const evidence = verifyEvidence(receipt, fetched);
const label =
  evidence.status === "verified"
    ? "Testnet evidence verified"
    : evidence.status === "mismatch"
      ? "Evidence mismatch"
      : "Unverified (evidence missing)";
console.log(`${label}: ${evidence.status === "verified" ? "yes" : "NO"}`);
for (const p of evidence.problems) console.log(`  - ${p}`);

console.log(
  JSON.stringify(
    {
      receipt: path,
      runId: receipt.runId,
      booksBalance,
      evidenceStatus: evidence.status,
      evidenceProblems: evidence.problems,
      checkedAt: new Date().toISOString(),
      horizonUrl: receipt.horizonUrl,
    },
    null,
    2
  )
);

process.exit(booksBalance && evidence.status === "verified" ? 0 : 1);
