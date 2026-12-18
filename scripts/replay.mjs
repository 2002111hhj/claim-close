// Headless testnet replay. Default: the reference two-row batch.
// CSV mode: npm run replay:csv -- examples/payouts.csv
//   options: --window <seconds> --out <export.json> --receipt-out <receipt.json>
// A judge can edit the third CSV row (label/amount/outcome) and follow it
// from input to fresh on-chain funding, claim/recovery, receipt, export.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Scenario } from "../src/scenario.mjs";
import { parsePayoutCsv } from "../src/csv.mjs";
import { fetchEvidence, verifyEvidence } from "../src/evidence.mjs";
import { exportReceipt, closeoutVerdict } from "../src/export.mjs";

function parseArgs(argv) {
  const args = { csv: null, out: null, receiptOut: null, window: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--csv") args.csv = argv[++i];
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--receipt-out") args.receiptOut = argv[++i];
    else if (arg === "--window") args.window = Number(argv[++i]);
    else if (!arg.startsWith("--") && !args.csv) args.csv = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
  console.log(`Wrote ${path}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const windowSeconds = args.window ?? Number(process.env.CLAIM_WINDOW_SECONDS ?? 90);
  if (!Number.isFinite(windowSeconds) || windowSeconds < 20 || windowSeconds > 3600) {
    throw new Error("Claim window must be between 20 and 3600 seconds");
  }

  let payoutRows;
  if (args.csv) {
    payoutRows = parsePayoutCsv(await readFile(args.csv, "utf8"));
    console.log(`CSV batch: ${payoutRows.length} rows from ${args.csv}`);
    for (const row of payoutRows) {
      console.log(`  ${row.id} ${row.label}: ${row.amount} XLM -> ${row.outcome}`);
    }
  }

  const scenario = new Scenario({ windowSeconds, payoutRows });
  const receipt = await scenario.runAll();

  const fetched = await fetchEvidence(receipt, { attempts: 5 });
  const evidence = verifyEvidence(receipt, fetched);
  receipt.evidence = {
    status: evidence.status,
    problems: evidence.problems,
    checkedAt: new Date().toISOString(),
  };
  const verdict = closeoutVerdict({
    receipt,
    books: { ok: receipt.booksBalance && receipt.verification?.ok, problems: receipt.verification?.problems ?? [] },
    evidence,
  });
  console.log(`Books balance: ${receipt.booksBalance ? "yes" : "NO"}`);
  console.log(`Testnet evidence: ${evidence.status}`);
  for (const problem of evidence.problems) console.log(`  - ${problem}`);
  console.log(`Verdict: ${verdict.readyToClose ? "READY TO CLOSE (release)" : "HOLD"}`);
  for (const blocker of verdict.blockers) {
    console.log(`  blocker${blocker.rowId ? ` row ${blocker.rowId}` : ""} [${blocker.state}]: ${blocker.reason}`);
  }
  console.log(JSON.stringify(receipt, null, 2));

  if (process.env.WRITE_EVIDENCE === "1") {
    await writeJson("docs/evidence/receipt.json", receipt);
  }
  if (args.receiptOut) await writeJson(args.receiptOut, receipt);
  const exportPath = args.out || (args.csv ? "docs/evidence/csv-replay-export.json" : null);
  if (exportPath) {
    await writeJson(exportPath, exportReceipt(receipt));
    console.log(`Independent check: npm run verify -- ${exportPath}`);
  }

  const hashes = [receipt.funding?.hash, ...receipt.rows.map((row) => row.claim?.hash)].filter(Boolean);
  for (const hash of hashes) {
    console.log(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  }

  if (!verdict.readyToClose) {
    console.error("Closeout verdict is HOLD.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err?.stack ?? err?.message ?? String(err));
  if (err?.cause) console.error("cause:", err.cause);
  process.exit(1);
});
