import {
  Horizon,
  Keypair,
  TransactionBuilder,
  Operation,
  Asset,
  Networks,
  BASE_FEE,
  Claimant,
  xdr,
  getClaimableBalanceIdFromResult,
  Memo,
  Account,
} from "@stellar/stellar-sdk";

export const HORIZON_URL = process.env.HORIZON_URL || "https://horizon-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;


async function fetchJsonRetry(url, attempts = 5) {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (res.ok) return await res.json();
      lastError = new Error(`GET ${url} failed: ${res.status}`);
      if (res.status < 500 && res.status !== 429) throw lastError;
    } catch (err) {
      lastError = err;
      if (err.message && err.message.startsWith("GET ") && !err.message.includes("429")) throw err;
    }
    await new Promise((r) => setTimeout(r, 1500 * i));
  }
  throw lastError;
}

export function makeServer() {
  return new Horizon.Server(HORIZON_URL);
}

export async function assertTestnet(server) {
  const root = await fetchJsonRetry(HORIZON_URL);
  if (root.network_passphrase !== PASSPHRASE) {
    throw new Error(
      `Wrong network: expected ${PASSPHRASE}, got ${root.network_passphrase}`
    );
  }
  return root;
}

export async function friendbotFund(publicKey) {
  const url = `https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`;
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    const body = await res.text();
    lastError = new Error(`Friendbot failed: ${res.status} ${body.slice(0, 300)}`);
    if (body.includes("already funded")) return { alreadyFunded: true };
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw lastError;
}

export async function latestLedger(server) {
  const ledgers = await fetchJsonRetry(`${HORIZON_URL}/ledgers?order=desc&limit=1`);
  const rec = ledgers._embedded.records[0];
  return {
    sequence: rec.sequence,
    closedAtIso: rec.closed_at,
    closedAtUnix: Math.floor(new Date(rec.closed_at).getTime() / 1000),
  };
}

export async function buildAndSubmit(server, sourceKeypair, operations, memoText) {
  const acctJson = await fetchJsonRetry(`${HORIZON_URL}/accounts/${sourceKeypair.publicKey()}`);
  const account = new Account(sourceKeypair.publicKey(), acctJson.sequence);
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  });
  for (const op of operations) {
    builder.addOperation(op);
  }
  builder.setTimeout(180);
  if (memoText) {
    builder.addMemo(Memo.text(memoText));
  }
  const tx = builder.build();
  tx.sign(sourceKeypair);
  const hash = Buffer.from(tx.hash()).toString("hex");
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      // Submit via fetch: the SDK axios path can hang in some runtimes;
      // Horizon accepts the same envelope as form-encoded tx XDR.
      const resp = await fetch(`${HORIZON_URL}/transactions`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ tx: tx.toXDR() }),
        signal: AbortSignal.timeout(45000),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const err = new Error(`Horizon submit ${resp.status}`);
        err.response = { data };
        throw err;
      }
      return data;
    } catch (err) {
      const codes = err?.response?.data?.extras?.result_codes;
      if (codes) {
        throw new Error(`Submit failed: ${JSON.stringify(codes)}`);
      }
      // Ambiguous failure (e.g. timeout): the envelope may still land.
      // Resolve by hash before resubmitting the identical envelope.
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const txRes = await fetch(`${HORIZON_URL}/transactions/${hash}`);
          const rec = txRes.ok ? await txRes.json() : null;
          if (rec && rec.successful) return rec;
          if (rec && !rec.successful) throw new Error(`Transaction ${hash} failed on-chain`);
        } catch (e) {
          if (e.message && e.message.includes("failed on-chain")) throw e;
          // 404: not ingested yet, keep polling
        }
      }
      if (attempt === 2) throw err;
    }
  }
}

export function createBatchOperations(rows, treasuryPublicKey, cutoffUnix) {
  const cutoffStr = String(cutoffUnix);
  return rows.map(({ recipient, amount }) => {
    const claimants = [
      new Claimant(recipient, Claimant.predicateBeforeAbsoluteTime(cutoffStr)),
      new Claimant(
        treasuryPublicKey,
        Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(cutoffStr))
      ),
    ];
    return Operation.createClaimableBalance({
      asset: Asset.native(),
      amount,
      claimants,
    });
  });
}

export function balanceIdsFromResult(resultXdr, count) {
  const txResult = xdr.TransactionResult.fromXdr(resultXdr, "base64");
  const ids = [];
  for (let i = 0; i < count; i++) {
    ids.push(getClaimableBalanceIdFromResult(txResult, i));
  }
  return ids;
}

export function stroops(amountString) {
  const s = String(amountString).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw new Error(`Invalid amount: ${amountString}`);
  }
  const [whole, frac = ""] = s.split(".");
  if (frac.length > 7) {
    throw new Error(`Too many decimal places: ${amountString}`);
  }
  const padded = frac.padEnd(7, "0");
  return BigInt(whole) * 10_000_000n + BigInt(padded);
}

export function formatXlm(stroopsBigInt) {
  const v = BigInt(stroopsBigInt);
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  const out = frac ? `${whole}.${frac}` : `${whole}`;
  return negative ? `-${out}` : out;
}
