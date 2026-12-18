// Payout CSV input for replay: one treasury, test XLM, one cutoff.
// Columns: label,recipient,amount,outcome
// recipient is a Stellar G-address or "demo" (a fresh testnet account the
// replay creates and can sign for). outcome is paid or recovered: the
// replay performs that closeout path so a judge-chosen row can be followed
// from CSV input to on-chain receipt.

export const MAX_CSV_ROWS = 12;
export const MAX_ROW_XLM = 1000;
export const MAX_TOTAL_XLM = 5000;

const G_ADDRESS = /^G[A-Z2-7]{55}$/;
const AMOUNT = /^\d+(\.\d{1,7})?$/;

function splitCsvLine(line, lineNo) {
  const fields = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
    } else if (ch === '"' && current === "") {
      quoted = true;
    } else if (ch === ",") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (quoted) throw new Error(`CSV line ${lineNo}: unterminated quoted field`);
  fields.push(current);
  return fields.map((field) => field.trim());
}

function stroopsOf(amount) {
  const [whole, frac = ""] = amount.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
}

export function parsePayoutCsv(text) {
  if (typeof text !== "string") throw new Error("CSV input must be text");
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (!lines.length) throw new Error("CSV line 1: file is empty");

  const header = splitCsvLine(lines[0], 1).map((field) => field.toLowerCase());
  const expected = ["label", "recipient", "amount", "outcome"];
  if (header.length !== expected.length || header.some((field, i) => field !== expected[i])) {
    throw new Error('CSV line 1: expected header "label,recipient,amount,outcome"');
  }

  const data = lines.slice(1);
  if (!data.length) throw new Error("CSV line 2: no payout rows");
  if (data.length > MAX_CSV_ROWS) {
    throw new Error(`CSV line ${MAX_CSV_ROWS + 2}: too many rows (max ${MAX_CSV_ROWS})`);
  }

  const labels = new Set();
  let totalStroops = 0n;
  return data.map((line, index) => {
    const lineNo = index + 2;
    if (!line.trim()) throw new Error(`CSV line ${lineNo}: empty row`);
    const fields = splitCsvLine(line, lineNo);
    if (fields.length !== 4) {
      throw new Error(`CSV line ${lineNo}: expected 4 fields, got ${fields.length}`);
    }
    const [label, recipient, amount, outcomeRaw] = fields;
    const outcome = outcomeRaw.toLowerCase();
    if (!label) throw new Error(`CSV line ${lineNo}: label is required`);
    if (labels.has(label)) throw new Error(`CSV line ${lineNo}: duplicate label "${label}"`);
    labels.add(label);
    if (recipient !== "demo" && !G_ADDRESS.test(recipient)) {
      throw new Error(`CSV line ${lineNo}: recipient must be a Stellar G-address or "demo"`);
    }
    if (!AMOUNT.test(amount) || stroopsOf(amount) <= 0n) {
      throw new Error(`CSV line ${lineNo}: amount must be positive XLM with at most 7 decimal places`);
    }
    if (stroopsOf(amount) > BigInt(MAX_ROW_XLM) * 10_000_000n) {
      throw new Error(`CSV line ${lineNo}: amount exceeds ${MAX_ROW_XLM} XLM per row`);
    }
    totalStroops += stroopsOf(amount);
    if (totalStroops > BigInt(MAX_TOTAL_XLM) * 10_000_000n) {
      throw new Error(`CSV line ${lineNo}: batch total exceeds ${MAX_TOTAL_XLM} XLM`);
    }
    if (outcome !== "paid" && outcome !== "recovered") {
      throw new Error(`CSV line ${lineNo}: outcome must be "paid" or "recovered"`);
    }
    if (outcome === "paid" && recipient !== "demo") {
      throw new Error(
        `CSV line ${lineNo}: a paid row needs recipient "demo" so replay can sign the claim; ` +
        "use recovered for an external address the treasury reclaims"
      );
    }
    return {
      id: String.fromCharCode(65 + index),
      label,
      recipient,
      amount,
      outcome,
    };
  });
}
