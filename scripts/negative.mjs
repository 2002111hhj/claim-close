// Live negative-case tests for Claim Close on Stellar testnet (free, Friendbot-funded).
//
// Fresh identities, a short claim window (~50s), and proof that the ledger
// itself rejects each abuse case, capturing Horizon result_codes for every
// rejection:
//   a. premature treasury reclaim before cutoff        -> rejected
//   b. wrong claimant (intruder claims Recipient B)    -> rejected
//   c. Recipient A claims 15, then double-claims       -> success, then rejected
//   d. after cutoff, Recipient B claims late           -> rejected;
//      treasury then recovers the 10                   -> success
//   e. overfunding: createClaimableBalance far above treasury funds ->
//      rejected (last, so it cannot disturb the flow above). "Overfunding"
//      means requesting more than the treasury's spendable balance: its
//      balance minus base reserves locked per live claimable balance and
//      fees. Case e requests 1,000,000 XLM from a ~10,000 XLM treasury.
//
// Prints a PASS/FAIL table, writes docs/evidence/negative-cases.json
// (public keys, hashes, result codes and timestamps only), and exits
// nonzero if any expectation fails.

import { Keypair, Operation, Asset, Claimant, Account, TransactionBuilder, Memo, BASE_FEE } from "@stellar/stellar-sdk";
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  makeServer,
  assertTestnet,
  friendbotFund,
  latestLedger,
  buildAndSubmit,
  createBatchOperations,
  balanceIdsFromResult,
  HORIZON_URL,
  PASSPHRASE,
} from "../src/stellar.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WINDOW_SECONDS = Number(process.env.NEGATIVE_WINDOW_SECONDS ?? 50);
const EVIDENCE_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "evidence", "negative-cases.json");

async function fetchAccount(publicKey) {
  const res = await fetch(`${HORIZON_URL}/accounts/${publicKey}`, {
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`GET account ${publicKey} failed: ${res.status}`);
  return res.json();
}

function nativeBalance(accountJson) {
  const row = (accountJson.balances ?? []).find((b) => b.asset_type === "native");
  return row ? row.balance : null;
}

// Submit one transaction and capture the outcome either way. Unlike
// buildAndSubmit (which throws a stringified error), this returns the
// structured Horizon result_codes and the locally computed tx hash for
// rejections, which is exactly the evidence these cases need.
// Retries only on tx_bad_seq (stale sequence read), rebuilding the envelope.
async function submitCapture(sourceKeypair, operations, memoText) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const acctJson = await fetchAccount(sourceKeypair.publicKey());
    const account = new Account(sourceKeypair.publicKey(), acctJson.sequence);
    const builder = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: PASSPHRASE,
    });
    for (const op of operations) builder.addOperation(op);
    builder.setTimeout(180);
    if (memoText) builder.addMemo(Memo.text(memoText));
    const tx = builder.build();
    tx.sign(sourceKeypair);
    const hash = Buffer.from(tx.hash()).toString("hex");
    const submittedAt = new Date().toISOString();

    const resp = await fetch(`${HORIZON_URL}/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tx: tx.toXDR() }),
      signal: AbortSignal.timeout(45000),
    });
    const data = await resp.json().catch(() => ({}));

    if (resp.ok) {
      return {
        ok: true,
        hash: data.hash ?? hash,
        ledger: data.ledger ?? null,
        httpStatus: resp.status,
        resultCodes: null,
        submittedAt,
      };
    }

    const resultCodes = data?.extras?.result_codes ?? null;
    if (resultCodes?.transaction === "tx_bad_seq" && attempt < 3) {
      await sleep(3000);
      continue;
    }

    // A failed-but-included transaction is still on chain: look it up by
    // hash so the evidence carries its ledger and successful=false.
    let ledger = null;
    let successful = null;
    for (let i = 0; i < 5; i++) {
      await sleep(2000);
      const txRes = await fetch(`${HORIZON_URL}/transactions/${hash}`).catch(() => null);
      if (txRes?.ok) {
        const rec = await txRes.json().catch(() => null);
        if (rec) {
          ledger = rec.ledger ?? null;
          successful = rec.successful ?? null;
          break;
        }
      }
    }

    return {
      ok: false,
      hash,
      ledger,
      successful,
      httpStatus: resp.status,
      resultCodes,
      submittedAt,
    };
  }
  throw new Error("submitCapture: exhausted attempts");
}

async function main() {
  const startedAt = new Date();
  const runId = startedAt.toISOString().replace(/[:.]/g, "-");
  const server = makeServer();
  await assertTestnet(server);
  console.log(`[${runId}] network ok: testnet, window=${WINDOW_SECONDS}s`);

  const treasury = Keypair.random();
  const recipientA = Keypair.random();
  const recipientB = Keypair.random();
  const intruder = Keypair.random();
  const accounts = {
    treasury: treasury.publicKey(),
    recipientA: recipientA.publicKey(),
    recipientB: recipientB.publicKey(),
    intruder: intruder.publicKey(),
  };
  for (const [role, key] of Object.entries(accounts)) console.log(`${role}=${key}`);

  await friendbotFund(treasury.publicKey());
  console.log("friendbot funded treasury");

  const setup = await buildAndSubmit(server, treasury, [
    Operation.createAccount({ destination: recipientA.publicKey(), startingBalance: "5" }),
    Operation.createAccount({ destination: recipientB.publicKey(), startingBalance: "5" }),
    Operation.createAccount({ destination: intruder.publicKey(), startingBalance: "5" }),
  ], "negative-setup");
  console.log(`setup tx hash=${setup.hash} ledger=${setup.ledger}`);

  // Fund the batch: 15 to A, 10 to B, each claimable by the recipient
  // strictly before cutoff and by the treasury only at/after cutoff.
  const { closedAtUnix } = await latestLedger(server);
  const cutoffUnix = closedAtUnix + WINDOW_SECONDS;
  console.log(`cutoffUnix=${cutoffUnix} (${new Date(cutoffUnix * 1000).toISOString()})`);

  const funding = await submitCapture(treasury, createBatchOperations(
    [
      { recipient: recipientA.publicKey(), amount: "15" },
      { recipient: recipientB.publicKey(), amount: "10" },
    ],
    treasury.publicKey(),
    cutoffUnix,
  ), "negative-fund");
  if (!funding.ok) {
    throw new Error(`Funding failed unexpectedly: ${JSON.stringify(funding.resultCodes)}`);
  }
  const [balanceIdA, balanceIdB] = balanceIdsFromResult(
    (await (await fetch(`${HORIZON_URL}/transactions/${funding.hash}`)).json()).result_xdr,
    2,
  );
  console.log(`funding tx hash=${funding.hash} ledger=${funding.ledger}`);
  console.log(`balanceId[A]=${balanceIdA}`);
  console.log(`balanceId[B]=${balanceIdB}`);

  const cases = [];
  async function recordCase({ id, label, expected, actor, balanceId, run }) {
    const before = await latestLedger(server).catch(() => null);
    const entry = {
      id,
      label,
      expected,
      actor,
      balanceId: balanceId ?? null,
      ledgerTimeBeforeUnix: before?.closedAtUnix ?? null,
      secondsToCutoffBefore: before ? cutoffUnix - before.closedAtUnix : null,
    };
    try {
      const result = await run();
      entry.actual = result.ok ? "success" : "rejected";
      entry.pass = entry.actual === expected && (result.ok || result.resultCodes !== null);
      entry.txHash = result.hash;
      entry.ledger = result.ledger;
      entry.httpStatus = result.httpStatus;
      entry.resultCodes = result.resultCodes;
      entry.submittedAt = result.submittedAt;
      if (result.successful !== undefined) entry.successfulOnChain = result.successful;
      if (result.extra) Object.assign(entry, result.extra);
    } catch (err) {
      entry.actual = "error";
      entry.pass = false;
      entry.error = err?.message ?? String(err);
    }
    cases.push(entry);
    const codes = entry.resultCodes ? JSON.stringify(entry.resultCodes) : "-";
    console.log(
      `${entry.pass ? "PASS" : "FAIL"} ${id} ${label}: expected=${expected} actual=${entry.actual} ` +
      `hash=${entry.txHash ?? "-"} codes=${codes}`,
    );
    return entry;
  }

  const claim = (keypair, balanceId, memo) => () =>
    submitCapture(keypair, [Operation.claimClaimableBalance({ balanceId })], memo);

  // a. Treasury tries to reclaim B's 10 before the cutoff.
  await recordCase({
    id: "a",
    label: "premature treasury reclaim of B balance before cutoff",
    expected: "rejected",
    actor: accounts.treasury,
    balanceId: balanceIdB,
    run: claim(treasury, balanceIdB, "neg-a-early-reclaim"),
  });

  // b. A third account (not a claimant) tries to claim B's 10.
  await recordCase({
    id: "b",
    label: "wrong claimant: intruder claims B balance",
    expected: "rejected",
    actor: accounts.intruder,
    balanceId: balanceIdB,
    run: claim(intruder, balanceIdB, "neg-b-wrong-claimant"),
  });

  // c. Recipient A claims the 15 in-window, then tries to claim it again.
  const aBalanceBefore = nativeBalance(await fetchAccount(recipientA.publicKey()));
  await recordCase({
    id: "c1",
    label: "recipient A claims 15 before cutoff",
    expected: "success",
    actor: accounts.recipientA,
    balanceId: balanceIdA,
    run: async () => {
      const result = await claim(recipientA, balanceIdA, "neg-c-claim-a")();
      const aBalanceAfter = nativeBalance(await fetchAccount(recipientA.publicKey()));
      return { ...result, extra: { claimantBalanceBefore: aBalanceBefore, claimantBalanceAfter: aBalanceAfter } };
    },
  });
  await recordCase({
    id: "c2",
    label: "double claim: recipient A claims same balance again",
    expected: "rejected",
    actor: accounts.recipientA,
    balanceId: balanceIdA,
    run: claim(recipientA, balanceIdA, "neg-c-double-claim"),
  });

  // Wait for the cutoff on ledger time (the clock predicates evaluate).
  const deadline = Date.now() + 300_000;
  while (true) {
    const { closedAtUnix: nowUnix } = await latestLedger(server);
    if (nowUnix >= cutoffUnix) {
      console.log(`cutoff reached at ledger time ${nowUnix}`);
      break;
    }
    if (Date.now() > deadline) throw new Error("Timeout waiting for cutoff");
    console.log(`waiting for cutoff: ${cutoffUnix - nowUnix}s remaining`);
    await sleep(3000);
  }

  // d. Recipient B is too late; the treasury then recovers the 10.
  await recordCase({
    id: "d1",
    label: "late claim: recipient B claims after cutoff",
    expected: "rejected",
    actor: accounts.recipientB,
    balanceId: balanceIdB,
    run: claim(recipientB, balanceIdB, "neg-d-late-claim"),
  });
  const treasuryBefore = nativeBalance(await fetchAccount(treasury.publicKey()));
  await recordCase({
    id: "d2",
    label: "treasury recovers 10 after cutoff",
    expected: "success",
    actor: accounts.treasury,
    balanceId: balanceIdB,
    run: async () => {
      const result = await claim(treasury, balanceIdB, "neg-d-recover")();
      const treasuryAfter = nativeBalance(await fetchAccount(treasury.publicKey()));
      return { ...result, extra: { claimantBalanceBefore: treasuryBefore, claimantBalanceAfter: treasuryAfter } };
    },
  });

  // e. Insufficient funds, last so it cannot disturb the flow: ask for
  // 1,000,000 XLM from a treasury holding roughly ten thousand. Creating a
  // claimable balance also locks a base reserve per balance, so the true
  // ceiling is balance minus reserves and fees; this request is far above
  // any of that.
  const treasuryBalanceBeforeE = nativeBalance(await fetchAccount(treasury.publicKey()));
  await recordCase({
    id: "e",
    label: "insufficient funds: create claimable balance of 1000000 XLM",
    expected: "rejected",
    actor: accounts.treasury,
    balanceId: null,
    run: async () => {
      const result = await submitCapture(treasury, [
        Operation.createClaimableBalance({
          asset: Asset.native(),
          amount: "1000000",
          claimants: [new Claimant(recipientA.publicKey(), Claimant.predicateUnconditional())],
        }),
      ], "neg-e-underfunded");
      return {
        ...result,
        extra: {
          requestedAmountXlm: "1000000",
          treasuryBalanceBeforeXlm: treasuryBalanceBeforeE,
          note: "Requested amount far exceeds treasury balance; a live claimable balance also locks a base reserve on top of its amount.",
        },
      };
    },
  });

  const finalBalances = {};
  for (const [role, key] of Object.entries(accounts)) {
    finalBalances[role] = nativeBalance(await fetchAccount(key));
  }

  const finishedAt = new Date();
  const passed = cases.filter((c) => c.pass).length;
  const evidence = {
    schema: "claim-close/negative-cases@1",
    network: PASSPHRASE,
    horizonUrl: HORIZON_URL,
    runId,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationSeconds: Math.round((finishedAt - startedAt) / 1000),
    windowSeconds: WINDOW_SECONDS,
    cutoffUnix,
    cutoffIso: new Date(cutoffUnix * 1000).toISOString(),
    accounts,
    setup: { hash: setup.hash, ledger: setup.ledger },
    funding: {
      hash: funding.hash,
      ledger: funding.ledger,
      amountsXlm: { recipientA: "15", recipientB: "10" },
      balanceIds: { recipientA: balanceIdA, recipientB: balanceIdB },
    },
    cases,
    finalBalancesXlm: finalBalances,
    summary: { total: cases.length, passed, failed: cases.length - passed, allPassed: passed === cases.length },
  };

  await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
  await writeFile(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`evidence written: ${EVIDENCE_PATH}`);

  console.log("\n| Case | Expectation | Actual | Result | Tx hash | Horizon result_codes |");
  console.log("|---|---|---|---|---|---|");
  for (const c of cases) {
    console.log(
      `| ${c.id} ${c.label} | ${c.expected} | ${c.actual} | ${c.pass ? "PASS" : "FAIL"} | ` +
      `${c.txHash ?? "-"} | ${c.resultCodes ? JSON.stringify(c.resultCodes) : "-"} |`,
    );
  }
  console.log(`\n${passed}/${cases.length} cases passed in ${evidence.durationSeconds}s`);

  if (!evidence.summary.allPassed) process.exit(1);
}

main().catch((err) => {
  console.error(err?.stack ?? err?.message ?? String(err));
  if (err?.cause) console.error("cause:", err.cause);
  process.exit(1);
});
