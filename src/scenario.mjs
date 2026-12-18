import { Keypair, Operation, BASE_FEE } from "@stellar/stellar-sdk";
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
} from "./stellar.mjs";
import { buildReceipt, verifyReceipt } from "./receipt.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const DEFAULT_PAYOUT_ROWS = [
  { id: "A", label: "Recipient A", recipient: "demo", amount: "15", outcome: "paid" },
  { id: "B", label: "Recipient B", recipient: "demo", amount: "10", outcome: "recovered" },
];

// One treasury, one cutoff, test XLM. Rows come from the default scenario
// or a payout CSV. A "demo" recipient gets a fresh testnet account the
// replay can sign for; an external G-address can only be a recovered row,
// because nobody here holds that recipient's key.
export class Scenario {
  constructor({ windowSeconds = 90, log = console.log, payoutRows = DEFAULT_PAYOUT_ROWS } = {}) {
    if (!Array.isArray(payoutRows) || payoutRows.length === 0) {
      throw new Error("Scenario needs at least one payout row");
    }
    this.windowSeconds = windowSeconds;
    this.log = log;
    this.payoutRows = payoutRows;
    this.runId = new Date().toISOString().replace(/[:.]/g, "-");
    this.server = makeServer();
    this.treasury = null;
    this.cutoffUnix = null;
    this.funding = null;
    this.rows = [];
    this.claims = [];
    this.feesStroops = 0n;
    this.stage = "init";
  }

  _require(stage) {
    if (this.stage !== stage) {
      throw new Error(`Expected stage "${stage}", got "${this.stage}"`);
    }
  }

  _addFee(opCount) {
    this.feesStroops += BigInt(BASE_FEE) * BigInt(opCount);
  }

  async setup() {
    this._require("init");
    await assertTestnet(this.server);
    this.log(`[${this.runId}] network ok: testnet`);

    this.treasury = Keypair.random();
    this.log(`treasury=${this.treasury.publicKey()}`);
    await friendbotFund(this.treasury.publicKey());
    this.log("friendbot funded treasury");

    this.rows = this.payoutRows.map((row, index) => {
      const demoKeypair = row.recipient === "demo" ? Keypair.random() : null;
      return {
        id: row.id || String.fromCharCode(65 + index),
        label: row.label,
        recipient: demoKeypair ? demoKeypair.publicKey() : row.recipient,
        amount: String(row.amount),
        outcome: row.outcome,
        balanceId: null,
        demoKeypair,
      };
    });
    for (const row of this.rows) {
      this.log(`row ${row.id} ${row.label}: recipient=${row.recipient} amount=${row.amount} outcome=${row.outcome}`);
      if (row.outcome === "paid" && !row.demoKeypair) {
        throw new Error(`Row ${row.id} is paid but replay cannot sign for ${row.recipient}`);
      }
    }

    const demoRows = this.rows.filter((row) => row.demoKeypair);
    if (demoRows.length) {
      const createAccounts = demoRows.map((row) =>
        Operation.createAccount({
          destination: row.recipient,
          startingBalance: "5",
        })
      );
      const res = await buildAndSubmit(this.server, this.treasury, createAccounts, "setup");
      this._addFee(createAccounts.length);
      this.log(`setup tx hash=${res.hash} ledger=${res.ledger} accounts=${demoRows.length}`);
    }

    this.stage = "ready";
    return { treasury: this.treasury.publicKey() };
  }

  async fundBatch() {
    this._require("ready");
    const { closedAtUnix } = await latestLedger(this.server);
    this.cutoffUnix = closedAtUnix + this.windowSeconds;
    this.log(`cutoffUnix=${this.cutoffUnix} (window=${this.windowSeconds}s)`);

    const ops = createBatchOperations(
      this.rows.map((row) => ({ recipient: row.recipient, amount: row.amount })),
      this.treasury.publicKey(),
      this.cutoffUnix
    );
    const res = await buildAndSubmit(this.server, this.treasury, ops, "claim-close");
    this._addFee(ops.length);
    this.funding = { hash: res.hash, ledger: res.ledger };
    this.log(`funding tx hash=${res.hash} ledger=${res.ledger} rows=${this.rows.length}`);

    const balanceIds = balanceIdsFromResult(res.result_xdr, this.rows.length);
    this.rows.forEach((row, index) => {
      row.balanceId = balanceIds[index];
      this.log(`balanceId[${row.id}]=${row.balanceId}`);
    });

    this.stage = "funded";
    return this.funding;
  }

  async _claim(row, signer, kind) {
    const res = await buildAndSubmit(
      this.server,
      signer,
      [Operation.claimClaimableBalance({ balanceId: row.balanceId })],
      `claim-${row.id}`
    );
    this._addFee(1);
    this.claims.push({
      balanceId: row.balanceId,
      claimant: signer.publicKey(),
      hash: res.hash,
      ledger: res.ledger,
      kind,
    });
    this.log(`row ${row.id} ${kind} hash=${res.hash} ledger=${res.ledger}`);
    return res;
  }

  async claimPaidRows() {
    this._require("funded");
    for (const row of this.rows.filter((candidate) => candidate.outcome === "paid")) {
      await this._claim(row, row.demoKeypair, "paid");
    }
    this.stage = "claimedPaid";
  }

  // Backwards-compatible name for the original two-row flow.
  async claimA() {
    return this.claimPaidRows();
  }

  async waitForCutoff() {
    this._require("claimedPaid");
    const deadline = Date.now() + 300_000;
    while (true) {
      const { closedAtUnix } = await latestLedger(this.server);
      const remaining = this.cutoffUnix - closedAtUnix;
      if (closedAtUnix >= this.cutoffUnix) {
        this.log(`cutoff reached at ledger time ${closedAtUnix}`);
        break;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timeout waiting for cutoff; ${remaining}s remaining`);
      }
      this.log(`waiting for cutoff: ${remaining}s remaining`);
      await sleep(3000);
    }
    this.stage = "cutoff";
    return { cutoffUnix: this.cutoffUnix };
  }

  async recoverRows() {
    this._require("cutoff");
    for (const row of this.rows.filter((candidate) => candidate.outcome === "recovered")) {
      await this._claim(row, this.treasury, "recovered");
    }
    this.stage = "done";
  }

  async reclaimB() {
    return this.recoverRows();
  }

  receipt() {
    const receipt = buildReceipt({
      runId: this.runId,
      network: PASSPHRASE,
      horizonUrl: HORIZON_URL,
      cutoffUnix: this.cutoffUnix,
      treasury: this.treasury.publicKey(),
      // Never let demo keypairs reach the receipt: public fields only.
      rows: this.rows.map(({ demoKeypair, ...row }) => row),
      funding: this.funding,
      claims: this.claims,
      feesStroops: this.feesStroops,
    });
    receipt.verification = verifyReceipt(receipt);
    this.log(`receipt verification: ${receipt.verification.ok}`);
    return receipt;
  }

  async runAll() {
    await this.setup();
    await this.fundBatch();
    await this.claimPaidRows();
    await this.waitForCutoff();
    await this.recoverRows();
    return this.receipt();
  }
}
