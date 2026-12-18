// Portable receipt export: the file an operator hands to a treasury reviewer.
// The reviewer needs no operator-local files — the envelope carries the
// receipt plus explicit operation references, and verification re-fetches
// those operations from Horizon instead of trusting the file.

export const RECEIPT_EXPORT_SCHEMA = "claim-close/receipt-export/v1";

export function operationRefsFor(receipt) {
  const rows = Array.isArray(receipt?.rows) ? receipt.rows : [];
  return {
    funding: receipt?.funding
      ? { hash: receipt.funding.hash, ledger: receipt.funding.ledger }
      : null,
    claims: rows
      .filter((row) => row?.claim?.hash)
      .map((row) => ({
        rowId: row.id,
        label: row.label,
        balanceId: row.balanceId,
        hash: row.claim.hash,
        ledger: row.claim.ledger,
        claimant: row.claim.claimant,
        kind: row.status,
      })),
  };
}

export function exportReceipt(receipt, exportedAt = new Date().toISOString()) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    throw new Error("exportReceipt: receipt must be an object");
  }
  return {
    schema: RECEIPT_EXPORT_SCHEMA,
    exportedAt,
    runId: receipt.runId ?? null,
    network: receipt.network,
    horizonUrl: receipt.horizonUrl,
    cutoff: receipt.cutoff,
    cutoffUnix: receipt.cutoffUnix,
    treasury: receipt.treasury,
    funding: receipt.funding ?? null,
    rows: receipt.rows ?? [],
    totals: receipt.totals,
    totalsXlm: receipt.totalsXlm,
    feesNote: receipt.feesNote,
    operationRefs: operationRefsFor(receipt),
    receipt,
  };
}

export function unwrapReceipt(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("receipt file must contain a JSON object");
  }
  if (input.schema === RECEIPT_EXPORT_SCHEMA) {
    if (!input.receipt || typeof input.receipt !== "object") {
      throw new Error("receipt export is missing its nested receipt");
    }
    return input.receipt;
  }
  return input;
}

function rowIdFromProblem(problem, rows) {
  const text = String(problem);
  const byId = text.match(/\brow\s+([A-Za-z0-9_-]+)\b/);
  if (byId && rows.some((row) => row.id === byId[1])) return byId[1];
  const byLabel = rows.find((row) => row.label && text.includes(row.label));
  return byLabel?.id ?? null;
}

// Release/hold decision for the treasury reviewer. Ready only when the
// books balance, Horizon evidence verifies, and no row is still open.
// Every blocker names the row (when row-specific) and the reason; missing
// evidence is "unverified", contradicted evidence is "mismatch".
export function closeoutVerdict({ receipt, books, evidence } = {}) {
  const rows = Array.isArray(receipt?.rows) ? receipt.rows : [];
  const blockers = [];
  const seen = new Set();
  const add = (rowId, state, reason) => {
    const key = `${rowId ?? ""}|${state}|${reason}`;
    if (seen.has(key)) return;
    seen.add(key);
    blockers.push({ rowId: rowId ?? null, state, reason });
  };

  if (!receipt || typeof receipt !== "object") {
    add(null, "unverified", "receipt is missing");
  }
  for (const row of rows) {
    if (row.status === "claimable") {
      add(row.id, "open", `${row.label} is still claimable; the round is not closed`);
    } else if (row.status === "unverified") {
      add(row.id, "unverified", `${row.label} has no confirmed outcome`);
    } else if (row.status !== "paid" && row.status !== "recovered") {
      add(row.id, "unverified", `${row.label} has unknown status ${JSON.stringify(row.status)}`);
    }
  }

  const booksOk = books === true || books?.ok === true;
  if (!booksOk) {
    const problems = Array.isArray(books?.problems) && books.problems.length
      ? books.problems
      : ["books do not balance"];
    for (const problem of problems) {
      add(rowIdFromProblem(problem, rows), "books", String(problem));
    }
  }

  if (!evidence || typeof evidence !== "object") {
    add(null, "unverified", "evidence was not checked against Horizon");
  } else if (evidence.status !== "verified") {
    const state = evidence.status === "mismatch" ? "mismatch" : "unverified";
    const problems = Array.isArray(evidence.problems) && evidence.problems.length
      ? evidence.problems
      : [`evidence status is ${evidence.status}`];
    for (const problem of problems) {
      const text = String(problem).replace(/^missing:\s*/, "");
      // Open-row evidence problems duplicate the row blockers above.
      if (/is not closed$/.test(text)) continue;
      add(rowIdFromProblem(text, rows), state, text);
    }
    if (blockers.length === 0) {
      add(null, state, `evidence status is ${evidence.status}`);
    }
  }

  const readyToClose = blockers.length === 0;
  return {
    readyToClose,
    decision: readyToClose ? "release" : "hold",
    blockers,
  };
}
