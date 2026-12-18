// Pure reconciliation logic for the browser operator view.
// public/index.html embeds the same algorithm inline so the page stays a
// single file with no external dependencies. Keep the two in sync;
// test/view-model.test.mjs checks the embedded receipt data against
// docs/evidence/receipt.json so the page cannot drift from the evidence.

export function parseXlmToStroops(value) {
  const s = String(value ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  if (frac.length > 7) return null;
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
}

export function formatXlm(stroops) {
  const v = BigInt(stroops);
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  const out = frac ? `${whole}.${frac}` : `${whole}`;
  return negative ? `-${out}` : out;
}

// rows: [{ id, label, amount (XLM string, editable), status, recipient,
//          claim: { hash, claimant } | null }]
// fundedStroops: the funded principal from the receipt (fees excluded).
// treasury: account that must be the claimant of every recovered row.
export function reconcileView({ rows, fundedStroops, treasury }) {
  const problems = [];
  let paid = 0n;
  let recovered = 0n;
  let outstanding = 0n;

  for (const row of rows) {
    const amount = parseXlmToStroops(row.amount);
    if (amount === null || amount <= 0n) {
      problems.push(`${row.label}: amount "${row.amount}" is not a positive XLM amount.`);
      continue;
    }
    if (row.status === "paid") {
      paid += amount;
      if (!row.claim?.hash) {
        problems.push(`${row.label}: marked paid but has no claim transaction.`);
      } else if (row.claim.claimant !== row.recipient) {
        problems.push(`${row.label}: marked paid but the claim transaction claimant is not the recipient.`);
      }
    } else if (row.status === "recovered") {
      recovered += amount;
      if (!row.claim?.hash) {
        problems.push(`${row.label}: marked recovered but has no claim transaction.`);
      } else if (row.claim.claimant !== treasury) {
        problems.push(`${row.label}: marked recovered but the claim transaction claimant is not the treasury.`);
      }
    } else if (row.status === "claimable") {
      outstanding += amount;
    } else if (row.status === "unverified") {
      outstanding += amount;
      problems.push(`${row.label}: status is unverified, so the batch is not closed.`);
    } else {
      problems.push(`${row.label}: unknown status "${row.status}".`);
    }
  }

  const accounted = paid + recovered + outstanding;
  if (accounted !== fundedStroops) {
    problems.push(
      `Rows add up to ${formatXlm(accounted)} XLM, but ${formatXlm(fundedStroops)} XLM was funded ` +
        `(difference ${formatXlm(accounted - fundedStroops)} XLM).`
    );
  }
  if (outstanding !== 0n) {
    problems.push(`${formatXlm(outstanding)} XLM is still outstanding, so the batch is not closed.`);
  }

  return {
    ok: problems.length === 0,
    problems,
    totalsStroops: { funded: fundedStroops, paid, recovered, outstanding },
    totalsXlm: {
      funded: formatXlm(fundedStroops),
      paid: formatXlm(paid),
      recovered: formatXlm(recovered),
      outstanding: formatXlm(outstanding),
    },
  };
}
