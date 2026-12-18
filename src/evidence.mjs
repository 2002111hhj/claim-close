// Evidence verification for treasury funding/claim receipts.
//
// Core invariant: absence of evidence is NEVER proof of correctness.
// A receipt can only be "verified" when every checked fact was actually
// observed and matched. If something is merely unobservable (fetch failed,
// entry is null, row is not closed yet), we report "unverified". Only an
// actively contradicted fact produces "mismatch". This prevents the classic
// bug where "nothing contradicted it" silently becomes "it is true".

/**
 * Parse a Horizon-style decimal amount string into BigInt stroops.
 * Horizon amounts have at most 7 fractional digits (1 XLM = 10^7 stroops).
 * Returns null for anything that is not a valid non-negative amount string.
 */
export function parseHorizonAmount(value) {
  if (typeof value !== "string") return null;
  if (value.length === 0) return null;
  // No sign, no exponent, no whitespace.
  if (!/^[0-9]+(\.[0-9]+)?$/.test(value)) return null;
  const dot = value.indexOf(".");
  let whole;
  let frac;
  if (dot === -1) {
    whole = value;
    frac = "";
  } else {
    whole = value.slice(0, dot);
    frac = value.slice(dot + 1);
  }
  if (frac.length > 7) return null;
  // "1." is rejected by the regex already; "1.00000001" rejected above.
  const padded = (frac + "0000000").slice(0, 7);
  try {
    return BigInt(whole) * 10000000n + BigInt(padded);
  } catch {
    return null;
  }
}

function isPlainObject(x) {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function isMissing(x) {
  return x === null || x === undefined;
}

function unixFromIso(iso) {
  if (typeof iso !== "string") return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.floor(t / 1000);
}

/**
 * Verify a receipt against fetched Horizon evidence.
 * Returns { status: "verified" | "unverified" | "mismatch", problems: string[] }.
 * Never throws on malformed fetched data.
 */
export function verifyEvidence(receipt, fetched) {
  const problems = [];
  const mismatch = (msg) => problems.push(msg);
  const missing = (msg) => problems.push("missing: " + msg);

  const safeReceipt = isPlainObject(receipt) ? receipt : {};
  const safeFetched = isPlainObject(fetched) ? fetched : {};

  const cutoffUnix = safeReceipt.cutoffUnix;
  const treasury = safeReceipt.treasury;
  const rows = Array.isArray(safeReceipt.rows) ? safeReceipt.rows : [];

  // Network binding is required: without the passphrase we cannot claim
  // the evidence came from the receipt's network at all.
  if (isMissing(safeFetched.networkPassphrase)) {
    missing("network passphrase not fetched");
  } else {
    if (safeFetched.networkPassphrase !== safeReceipt.network) {
      mismatch(
        `network passphrase mismatch: expected ${JSON.stringify(safeReceipt.network)}, got ${JSON.stringify(safeFetched.networkPassphrase)}`
      );
    }
  }

  // --- Funding transaction ---
  const receiptFunding = isPlainObject(safeReceipt.funding) ? safeReceipt.funding : null;
  const fetchedFunding = isPlainObject(safeFetched.funding) ? safeFetched.funding : null;

  if (receiptFunding === null) {
    // A receipt with no funding transaction has nothing binding its rows
    // to the chain; that is missing evidence, never verified.
    missing("receipt has no funding transaction");
  } else if (fetchedFunding === null) {
    // Funding hash is referenced but we have no evidence for it -> missing, not verified.
    missing(`funding transaction ${receiptFunding.hash} not fetched`);
  } else {
    const tx = isPlainObject(fetchedFunding.tx) ? fetchedFunding.tx : null;
    if (tx === null) {
      missing(`funding transaction ${receiptFunding.hash} record absent`);
    } else {
      if (tx.hash !== receiptFunding.hash) {
        mismatch(`funding tx.hash mismatch: expected ${receiptFunding.hash}, got ${tx.hash}`);
      }
      if (tx.successful !== true) {
        mismatch(`funding tx.successful is not true: got ${tx.successful}`);
      }
      if (tx.ledger !== receiptFunding.ledger) {
        mismatch(`funding tx.ledger mismatch: expected ${receiptFunding.ledger}, got ${tx.ledger}`);
      }
      if (tx.source_account !== treasury) {
        mismatch(`funding tx.source_account mismatch: expected ${treasury}, got ${tx.source_account}`);
      }
    }

    const rawOps = Array.isArray(fetchedFunding.operations) ? fetchedFunding.operations : [];
    const fundingOps = rawOps.filter(
      (op) => isPlainObject(op) && op.type === "create_claimable_balance"
    );

    if (fundingOps.length !== rows.length) {
      mismatch(
        `funding create_claimable_balance op count mismatch: expected ${rows.length}, got ${fundingOps.length}`
      );
    }

    const used = new Set();
    const cutoffStr = String(cutoffUnix);

    for (const row of rows) {
      if (!isPlainObject(row)) continue;
      const claimantMatch = (c) =>
        isPlainObject(c) &&
        isPlainObject(c.predicate) &&
        c.predicate.abs_before_epoch === cutoffStr;

      const notClaimantMatch = (c) =>
        isPlainObject(c) &&
        isPlainObject(c.predicate) &&
        isPlainObject(c.predicate.not) &&
        c.predicate.not.abs_before_epoch === cutoffStr;

      let matchedIdx = -1;
      for (let i = 0; i < fundingOps.length; i++) {
        if (used.has(i)) continue;
        const op = fundingOps[i];
        const claimants = Array.isArray(op.claimants) ? op.claimants : [];
        const hasRecipient = claimants.some(
          (c) => isPlainObject(c) && c.destination === row.recipient && claimantMatch(c)
        );
        const hasTreasury = claimants.some(
          (c) => isPlainObject(c) && c.destination === treasury && notClaimantMatch(c)
        );
        if (hasRecipient && hasTreasury) {
          matchedIdx = i;
          break;
        }
      }

      if (matchedIdx === -1) {
        mismatch(
          `row ${row.id}: no unused create_claimable_balance op matches recipient/predicate`
        );
        continue;
      }
      used.add(matchedIdx);
      const op = fundingOps[matchedIdx];

      if (op.source_account !== treasury) {
        mismatch(
          `row ${row.id}: funding op source_account mismatch: expected ${treasury}, got ${op.source_account}`
        );
      }
      if (op.asset !== "native") {
        mismatch(`row ${row.id}: funding op asset mismatch: expected "native", got ${JSON.stringify(op.asset)}`);
      }
      const opAmount = parseHorizonAmount(op.amount);
      let expectedAmount;
      try {
        expectedAmount = BigInt(row.amountStroops);
      } catch {
        expectedAmount = null;
        mismatch(`row ${row.id}: invalid amountStroops ${JSON.stringify(row.amountStroops)}`);
      }
      if (expectedAmount !== null && opAmount !== expectedAmount) {
        mismatch(
          `row ${row.id}: funding op amount mismatch: expected ${expectedAmount} stroops, got ${opAmount} stroops (${JSON.stringify(op.amount)})`
        );
      }
      if (op.transaction_successful === false) {
        mismatch(`row ${row.id}: funding op transaction_successful is false`);
      }
    }
  }

  // --- Per-row closure and claim evidence ---
  const claims = isPlainObject(safeFetched.claims) ? safeFetched.claims : {};

  for (const row of rows) {
    if (!isPlainObject(row)) continue;

    if (row.status === "claimable" || row.status === "unverified") {
      // Not yet closed: cannot be verified and is not a mismatch.
      missing(`row ${row.id} is not closed`);
      continue;
    }

    if (row.status !== "paid" && row.status !== "recovered") {
      // Unknown status: treat as absent evidence rather than trusting it.
      missing(`row ${row.id} has unrecognized status ${JSON.stringify(row.status)}`);
      continue;
    }

    const expectedClaimant = row.status === "paid" ? row.recipient : treasury;
    const claim = isPlainObject(row.claim) ? row.claim : null;

    if (claim === null) {
      mismatch(`row ${row.id}: expected claim for status ${row.status} but row.claim is null`);
      continue;
    }

    const fetchedClaim = Object.prototype.hasOwnProperty.call(claims, claim.hash)
      ? claims[claim.hash]
      : undefined;

    if (isMissing(fetchedClaim)) {
      missing(`row ${row.id}: claim transaction ${claim.hash} not fetched`);
      continue;
    }

    const ctx = isPlainObject(fetchedClaim) ? fetchedClaim : null;
    if (ctx === null) {
      missing(`row ${row.id}: claim entry for ${claim.hash} is malformed`);
      continue;
    }

    const tx = isPlainObject(ctx.tx) ? ctx.tx : null;
    if (tx === null) {
      missing(`row ${row.id}: claim tx record for ${claim.hash} absent`);
    } else {
      if (tx.hash !== claim.hash) {
        mismatch(`row ${row.id}: claim tx.hash mismatch: expected ${claim.hash}, got ${tx.hash}`);
      }
      if (tx.successful !== true) {
        mismatch(`row ${row.id}: claim tx.successful is not true: got ${tx.successful}`);
      }
      if (tx.ledger !== claim.ledger) {
        mismatch(`row ${row.id}: claim tx.ledger mismatch: expected ${claim.ledger}, got ${tx.ledger}`);
      }

      const createdUnix = unixFromIso(tx.created_at);
      if (createdUnix === null) {
        mismatch(`row ${row.id}: claim tx.created_at unparseable: ${JSON.stringify(tx.created_at)}`);
      } else if (row.status === "paid" && !(createdUnix < cutoffUnix)) {
        mismatch(
          `row ${row.id}: paid claim must occur before cutoff ${cutoffUnix}, got ${createdUnix}`
        );
      } else if (row.status === "recovered" && !(createdUnix >= cutoffUnix)) {
        mismatch(
          `row ${row.id}: recovered claim must occur at/after cutoff ${cutoffUnix}, got ${createdUnix}`
        );
      }
    }

    const rawOps = Array.isArray(ctx.operations) ? ctx.operations : [];
    const claimOps = rawOps.filter(
      (op) => isPlainObject(op) && op.type === "claim_claimable_balance"
    );
    const matchingOp = claimOps.find(
      (op) =>
        op.balance_id === row.balanceId &&
        op.claimant === expectedClaimant &&
        op.source_account === expectedClaimant &&
        op.transaction_successful !== false
    );
    if (!matchingOp) {
      mismatch(
        `row ${row.id}: no claim_claimable_balance op matches balance_id, claimant, and source_account`
      );
    }

    // If the claim record itself was absent we still ran the op check above
    // (which yields a mismatch); that is intentional: we know the expected op
    // is not present in the evidence we have.
  }

  let hasMismatch = false;
  let hasMissing = false;
  for (const p of problems) {
    if (p.startsWith("missing: ")) hasMissing = true;
    else hasMismatch = true;
  }

  let status;
  if (hasMismatch) status = "mismatch";
  else if (hasMissing) status = "unverified";
  else status = "verified";

  return { status, problems };
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getJson(url, fetchFn, attempts) {
  for (let i = 0; i < attempts; i++) {
    let res;
    try {
      res = await fetchFn(url);
    } catch {
      // Network error: retry.
      if (i < attempts - 1) {
        await sleep(500 * (i + 1));
        continue;
      }
      return null;
    }
    if (res && res.ok) {
      try {
        return await res.json();
      } catch {
        return null;
      }
    }
    const status = res && typeof res.status === "number" ? res.status : 0;
    if ((status >= 500 || status === 429) && i < attempts - 1) {
      await sleep(500 * (i + 1));
      continue;
    }
    // 4xx (other than 429) is definitive: evidence does not exist.
    return null;
  }
  return null;
}

async function fetchTxAndOps(horizonUrl, hash, fetchFn, attempts) {
  if (typeof hash !== "string" || hash.length === 0) return null;
  const tx = await getJson(`${horizonUrl}/transactions/${hash}`, fetchFn, attempts);
  if (isMissing(tx)) return null;
  const opsJson = await getJson(
    `${horizonUrl}/transactions/${hash}/operations?limit=200`,
    fetchFn,
    attempts
  );
  // Operations are the binding evidence; if they cannot be fetched the
  // entry is missing (unverified), not a mismatch.
  if (
    !isPlainObject(opsJson) ||
    !isPlainObject(opsJson._embedded) ||
    !Array.isArray(opsJson._embedded.records)
  ) {
    return null;
  }
  return { tx, operations: opsJson._embedded.records };
}

/**
 * Fetch Horizon evidence for a receipt.
 * Any failed fetch produces a null entry (treated as missing evidence),
 * never an exception.
 */
export async function fetchEvidence(receipt, options = {}) {
  const { horizonUrl, fetchFn = fetch, attempts = 3 } = options || {};
  const base = String(
    horizonUrl || (isPlainObject(receipt) && receipt.horizonUrl) || "https://horizon-testnet.stellar.org"
  ).replace(/\/+$/, "");

  const result = {
    networkPassphrase: null,
    funding: null,
    claims: {},
  };

  try {
    const root = await getJson(`${base}/`, fetchFn, attempts);
    if (isPlainObject(root) && typeof root.network_passphrase === "string") {
      result.networkPassphrase = root.network_passphrase;
    }
  } catch {
    // Defensive: never throw.
  }

  const safeReceipt = isPlainObject(receipt) ? receipt : {};
  const funding = isPlainObject(safeReceipt.funding) ? safeReceipt.funding : null;
  if (funding && typeof funding.hash === "string") {
    try {
      result.funding = await fetchTxAndOps(base, funding.hash, fetchFn, attempts);
    } catch {
      result.funding = null;
    }
  }

  const rows = Array.isArray(safeReceipt.rows) ? safeReceipt.rows : [];
  for (const row of rows) {
    if (!isPlainObject(row)) continue;
    const claim = isPlainObject(row.claim) ? row.claim : null;
    if (!claim || typeof claim.hash !== "string") continue;
    try {
      result.claims[claim.hash] = await fetchTxAndOps(base, claim.hash, fetchFn, attempts);
    } catch {
      result.claims[claim.hash] = null;
    }
  }

  return result;
}
