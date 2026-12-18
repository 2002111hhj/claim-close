import { stroops, formatXlm } from './stellar.mjs';

const isPositive = (v) => BigInt(v) > 0n;

function toBigInt(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || !Number.isInteger(v)) throw new Error('non-integer number');
    return BigInt(v);
  }
  return BigInt(String(v));
}

export function buildReceipt({
  runId,
  network,
  horizonUrl,
  cutoffUnix,
  treasury,
  rows,
  funding,
  claims,
  feesStroops,
}) {
  const fees = toBigInt(feesStroops ?? 0);

  const rowByBalance = new Map();
  for (const r of rows) {
    if (r.balanceId) rowByBalance.set(r.balanceId, r);
  }

  const rejectedClaims = [];
  const verifiedByBalance = new Map();

  for (const c of claims || []) {
    const row = rowByBalance.get(c.balanceId);
    if (!row) {
      rejectedClaims.push({ ...c, reason: 'unknown balanceId' });
      continue;
    }
    const expectedClaimant = c.kind === 'paid' ? row.recipient : c.kind === 'recovered' ? treasury : null;
    if (!expectedClaimant) {
      rejectedClaims.push({ ...c, reason: 'invalid kind' });
      continue;
    }
    if (c.claimant !== expectedClaimant) {
      rejectedClaims.push({ ...c, reason: 'claimant mismatch' });
      continue;
    }
    if (!c.hash || c.ledger == null) {
      rejectedClaims.push({ ...c, reason: 'missing hash or ledger' });
      continue;
    }
    if (verifiedByBalance.has(c.balanceId)) {
      rejectedClaims.push({ ...c, reason: 'duplicate claim' });
      continue;
    }
    verifiedByBalance.set(c.balanceId, c);
  }

  let paidStroops = 0n;
  let recoveredStroops = 0n;
  let outstandingStroops = 0n;
  const hasFunding = Boolean(funding && funding.hash);

  const outRows = rows.map((r) => {
    const amountStroops = toBigInt(stroops(r.amount));
    const claim = verifiedByBalance.get(r.balanceId) || null;
    let status;
    if (claim) {
      status = claim.kind;
      if (claim.kind === 'paid') paidStroops += amountStroops;
      else recoveredStroops += amountStroops;
    } else if (hasFunding && r.balanceId) {
      status = 'claimable';
      outstandingStroops += amountStroops;
    } else {
      status = 'unverified';
    }
    return {
      ...r,
      amountStroops: amountStroops.toString(),
      status,
      claim: claim ? { hash: claim.hash, ledger: claim.ledger, claimant: claim.claimant } : null,
    };
  });

  const totalRowStroops = outRows.reduce((acc, r) => acc + BigInt(r.amountStroops), 0n);
  const fundedStroops = hasFunding ? totalRowStroops : 0n; // principal only; fees reported separately
  const reconciled = hasFunding && outstandingStroops === 0n && fundedStroops === paidStroops + recoveredStroops;

  const totals = {
    fundedStroops: fundedStroops.toString(),
    paidStroops: paidStroops.toString(),
    recoveredStroops: recoveredStroops.toString(),
    outstandingStroops: outstandingStroops.toString(),
    feesStroops: fees.toString(),
  };

  const totalsXlm = {
    funded: formatXlm(fundedStroops),
    paid: formatXlm(paidStroops),
    recovered: formatXlm(recoveredStroops),
    outstanding: formatXlm(outstandingStroops),
    fees: formatXlm(fees),
  };

  return {
    runId,
    network,
    horizonUrl,
    cutoff: new Date(cutoffUnix * 1000).toISOString(),
    cutoffUnix,
    treasury,
    funding: funding || null,
    rows: outRows,
    totals,
    totalsXlm,
    // Two different claims, kept separate on purpose:
    // booksBalance = the receipt's own arithmetic closes (funded = paid +
    // recovered, nothing outstanding). It says nothing about the chain.
    // evidence.status = whether funding/claim operations were fetched from
    // Horizon and bound to this receipt (src/evidence.mjs). A fresh receipt
    // is always "unverified" until that check actually runs.
    booksBalance: reconciled,
    reconciled, // deprecated alias of booksBalance, kept for old readers
    evidence: {
      status: "unverified",
      problems: ["missing: not checked against Horizon yet (run npm run verify)"],
    },
    feesNote:
      "calculated demo fee, including setup (BASE_FEE x operations, incl. account creation); reported separately from principal",
    rejectedClaims,
  };
}

export function verifyReceipt(receipt) {
  const problems = [];
  if (!receipt || typeof receipt !== 'object') {
    return { ok: false, problems: ['receipt is not an object'] };
  }

  const t = receipt.totals || {};
  let funded, paid, recovered, outstanding, fees;
  try {
    funded = toBigInt(t.fundedStroops);
    paid = toBigInt(t.paidStroops);
    recovered = toBigInt(t.recoveredStroops);
    outstanding = toBigInt(t.outstandingStroops);
    fees = toBigInt(t.feesStroops);
  } catch (e) {
    problems.push('totals are not valid integers');
    return { ok: false, problems };
  }

  if (funded < 0n) problems.push('fundedStroops negative');
  if (paid < 0n) problems.push('paidStroops negative');
  if (recovered < 0n) problems.push('recoveredStroops negative');
  if (outstanding < 0n) problems.push('outstandingStroops negative');
  if (fees < 0n) problems.push('feesStroops negative');

  if (funded !== paid + recovered + outstanding) {
    problems.push('fundedStroops does not equal paid+recovered+outstanding (fees are separate)');
  }

  const expectedReconciled = Boolean(receipt.funding) && outstanding === 0n && funded === paid + recovered;
  if (receipt.reconciled !== expectedReconciled) {
    problems.push('reconciled flag inconsistent with totals');
  }
  if (receipt.booksBalance !== undefined && receipt.booksBalance !== expectedReconciled) {
    problems.push('booksBalance flag inconsistent with totals');
  }
  // Arithmetic verification must never assert on-chain evidence: a receipt
  // claiming evidence "verified" without a checker record is inconsistent.
  if (receipt.evidence?.status === 'verified' && !receipt.evidence.checkedAt) {
    problems.push('evidence claims verified without checkedAt record');
  }

  if (outstanding !== 0n && receipt.reconciled === true) {
    problems.push('reconciled true but outstanding non-zero');
  }

  const rows = Array.isArray(receipt.rows) ? receipt.rows : [];
  let sumPaid = 0n;
  let sumRecovered = 0n;
  let sumOutstanding = 0n;

  for (const r of rows) {
    let amt;
    try {
      amt = toBigInt(r.amountStroops);
    } catch (e) {
      problems.push(`row ${r.id}: invalid amountStroops`);
      continue;
    }
    if (!isPositive(amt)) {
      problems.push(`row ${r.id}: amount not positive`);
    }
    if (r.status === 'paid' || r.status === 'recovered') {
      if (!r.claim || !r.claim.hash || r.claim.ledger == null) {
        problems.push(`row ${r.id}: ${r.status} missing claim hash/ledger`);
      }
      if (r.status === 'paid') sumPaid += amt;
      else sumRecovered += amt;
    } else if (r.status === 'claimable') {
      sumOutstanding += amt;
    } else if (r.status !== 'unverified') {
      problems.push(`row ${r.id}: unknown status ${r.status}`);
    }
  }

  if (sumPaid !== paid) problems.push('sum of paid rows does not equal paidStroops');
  if (sumRecovered !== recovered) problems.push('sum of recovered rows does not equal recoveredStroops');
  if (sumOutstanding !== outstanding) {
    problems.push('sum of claimable rows does not equal outstandingStroops');
  }

  return { ok: problems.length === 0, problems };
}
