import { Scenario } from "../src/scenario.mjs";
import { fetchEvidence, verifyEvidence } from "../src/evidence.mjs";
import { writeFile, mkdir } from "node:fs/promises";

async function main() {
  const windowSeconds = Number(process.env.CLAIM_WINDOW_SECONDS ?? 90);
  const scenario = new Scenario({ windowSeconds });
  const receipt = await scenario.runAll();

  // Books balancing is not on-chain proof: fetch the funding/claim
  // operations back from Horizon and bind them to the receipt before
  // claiming success. Missing evidence stays Unverified and fails the run.
  const fetched = await fetchEvidence(receipt, { attempts: 5 });
  const evidence = verifyEvidence(receipt, fetched);
  receipt.evidence = {
    status: evidence.status,
    problems: evidence.problems,
    checkedAt: new Date().toISOString(),
  };
  console.log(`Books balance: ${receipt.booksBalance ? "yes" : "NO"}`);
  console.log(`Testnet evidence: ${evidence.status}`);
  for (const p of evidence.problems) console.log(`  - ${p}`);

  console.log(JSON.stringify(receipt, null, 2));

  if (process.env.WRITE_EVIDENCE === "1") {
    await mkdir("docs/evidence", { recursive: true });
    await writeFile("docs/evidence/receipt.json", JSON.stringify(receipt, null, 2));
  }

  const txHashes = [];
  if (receipt.funding?.hash) txHashes.push(receipt.funding.hash);
  for (const row of receipt.rows ?? []) {
    if (row.claim?.hash) txHashes.push(row.claim.hash);
  }
  for (const hash of txHashes) {
    console.log(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  }

  if (receipt.booksBalance && receipt.verification?.ok && receipt.evidence.status === "verified") {
    process.exit(0);
  }

  console.error("Reconciliation or verification failed.");
  if (!receipt.reconciled) {
    console.error("reconciled: false");
  }
  const problems = receipt.verification?.problems ?? receipt.problems ?? [];
  if (problems.length) {
    console.error("Problems:");
    for (const p of problems) {
      console.error(`- ${typeof p === "string" ? p : JSON.stringify(p)}`);
    }
  }
  process.exit(1);
}

main().catch((err) => {
  console.error(err?.stack ?? err?.message ?? String(err)); if (err?.cause) console.error("cause:", err.cause);
  process.exit(1);
});
