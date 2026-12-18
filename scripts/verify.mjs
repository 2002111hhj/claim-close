// Independent second-person verification. Input may be a legacy receipt or
// a claim-close/receipt-export/v1 envelope handed over by the operator.
// Nothing operator-local is trusted: books are recomputed and funding/claim
// operations are re-fetched from Horizon and bound to the receipt.
//
// Usage: npm run verify [-- path/to/receipt-or-export.json]
// Exit 0 only when the closeout verdict is release (ready to close).
import { readFile } from "node:fs/promises";
import { verifyReceipt } from "../src/receipt.mjs";
import { fetchEvidence, verifyEvidence } from "../src/evidence.mjs";
import { unwrapReceipt, closeoutVerdict, RECEIPT_EXPORT_SCHEMA } from "../src/export.mjs";

const path = process.argv[2] || "docs/evidence/receipt.json";
const input = JSON.parse(await readFile(path, "utf8"));
const receipt = unwrapReceipt(input);
const inputSchema = input.schema === RECEIPT_EXPORT_SCHEMA ? input.schema : "legacy-receipt";

const books = verifyReceipt(receipt);
const booksBalance = Boolean(receipt.booksBalance ?? receipt.reconciled) && books.ok;
console.log(`Input: ${path} (${inputSchema})`);
console.log(`Books balance: ${booksBalance ? "yes" : "NO"}`);
for (const problem of books.problems) console.log(`  - ${problem}`);

const fetched = await fetchEvidence(receipt, { attempts: 3 });
const evidence = verifyEvidence(receipt, fetched);
const label =
  evidence.status === "verified"
    ? "Testnet evidence verified"
    : evidence.status === "mismatch"
      ? "Evidence mismatch"
      : "Unverified (evidence missing)";
console.log(`${label}: ${evidence.status === "verified" ? "yes" : "NO"}`);
for (const problem of evidence.problems) console.log(`  - ${problem}`);

const verdict = closeoutVerdict({
  receipt,
  books: { ok: booksBalance, problems: books.problems },
  evidence,
});
console.log(
  verdict.readyToClose
    ? "Verdict: READY TO CLOSE (release)"
    : "Verdict: HOLD — do not close this round yet"
);
for (const blocker of verdict.blockers) {
  console.log(`  blocker${blocker.rowId ? ` row ${blocker.rowId}` : ""} [${blocker.state}]: ${blocker.reason}`);
}

console.log(
  JSON.stringify(
    {
      receipt: path,
      inputSchema,
      runId: receipt.runId,
      booksBalance,
      evidenceStatus: evidence.status,
      evidenceProblems: evidence.problems,
      verdict,
      checkedAt: new Date().toISOString(),
      horizonUrl: receipt.horizonUrl,
    },
    null,
    2
  )
);

process.exit(verdict.readyToClose ? 0 : 1);
