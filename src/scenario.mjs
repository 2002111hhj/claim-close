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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Scenario {
  constructor({ windowSeconds = 90, log = console.log } = {}) {
    this.windowSeconds = windowSeconds;
    this.log = log;
    this.runId = new Date().toISOString().replace(/[:.]/g, "-");
    this.server = makeServer();
    this.treasury = null;
    this.recipientA = null;
    this.recipientB = null;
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
    this.recipientA = Keypair.random();
    this.recipientB = Keypair.random();
    this.log(`treasury=${this.treasury.publicKey()}`);
    this.log(`recipientA=${this.recipientA.publicKey()}`);
    this.log(`recipientB=${this.recipientB.publicKey()}`);

    await friendbotFund(this.treasury.publicKey());
    this.log(`friendbot funded treasury`);

    const createAccounts = [
      Operation.createAccount({
        destination: this.recipientA.publicKey(),
        startingBalance: "5",
      }),
      Operation.createAccount({
        destination: this.recipientB.publicKey(),
        startingBalance: "5",
      }),
    ];
    const res = await buildAndSubmit(this.server, this.treasury, createAccounts, "setup");
    this._addFee(2);
    this.log(`setup tx hash=${res.hash} ledger=${res.ledger}`);

    this.rows = [
      {
        id: "A",
        label: "Recipient A",
        recipient: this.recipientA.publicKey(),
        amount: "15",
        balanceId: null,
      },
      {
        id: "B",
        label: "Recipient B",
        recipient: this.recipientB.publicKey(),
        amount: "10",
        balanceId: null,
      },
    ];

    this.stage = "ready";
    return { treasury: this.treasury.publicKey() };
  }

  async fundBatch() {
    this._require("ready");
    const { closedAtUnix } = await latestLedger(this.server);
    this.cutoffUnix = closedAtUnix + this.windowSeconds;
    this.log(`cutoffUnix=${this.cutoffUnix} (window=${this.windowSeconds}s)`);

    const ops = createBatchOperations(
      this.rows.map((r) => ({ recipient: r.recipient, amount: r.amount })),
      this.treasury.publicKey(),
      this.cutoffUnix,
    );

    const res = await buildAndSubmit(this.server, this.treasury, ops, "claim-close");
    this._addFee(2);
    this.funding = { hash: res.hash, ledger: res.ledger };
    this.log(`funding tx hash=${res.hash} ledger=${res.ledger}`);

    const balanceIds = balanceIdsFromResult(res.result_xdr, 2);
    this.rows[0].balanceId = balanceIds[0];
    this.rows[1].balanceId = balanceIds[1];
    this.log(`balanceId[A]=${this.rows[0].balanceId}`);
    this.log(`balanceId[B]=${this.rows[1].balanceId}`);

    this.stage = "funded";
    return this.funding;
  }

  async claimA() {
    this._require("funded");
    const row = this.rows[0];
    const res = await buildAndSubmit(this.server, this.recipientA,
      [Operation.claimClaimableBalance({ balanceId: row.balanceId })], "claimA");
    this._addFee(1);
    this.claims.push({
      balanceId: row.balanceId,
      claimant: this.recipientA.publicKey(),
      hash: res.hash,
      ledger: res.ledger,
      kind: "paid",
    });
    this.log(`claimA hash=${res.hash} ledger=${res.ledger}`);

    this.stage = "claimedA";
    return res;
  }

  async waitForCutoff() {
    this._require("claimedA");
    const deadline = Date.now() + 300_000;
    while (true) {
      const { closedAtUnix } = await latestLedger(this.server);
      const remaining = this.cutoffUnix - closedAtUnix;
      if (closedAtUnix >= this.cutoffUnix) {
        this.log(`cutoff reached at ledger time ${closedAtUnix}`);
        break;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `Timeout waiting for cutoff; ${remaining}s remaining`,
        );
      }
      this.log(`waiting for cutoff: ${remaining}s remaining`);
      await sleep(3000);
    }

    this.stage = "cutoff";
    return { cutoffUnix: this.cutoffUnix };
  }

  async reclaimB() {
    this._require("cutoff");
    const row = this.rows[1];
    const res = await buildAndSubmit(this.server, this.treasury,
      [Operation.claimClaimableBalance({ balanceId: row.balanceId })], "reclaimB");
    this._addFee(1);
    this.claims.push({
      balanceId: row.balanceId,
      claimant: this.treasury.publicKey(),
      hash: res.hash,
      ledger: res.ledger,
      kind: "recovered",
    });
    this.log(`reclaimB hash=${res.hash} ledger=${res.ledger}`);

    this.stage = "done";
    return res;
  }

  receipt() {
    const receipt = buildReceipt({
      runId: this.runId,
      network: PASSPHRASE,
      horizonUrl: HORIZON_URL,
      cutoffUnix: this.cutoffUnix,
      treasury: this.treasury.publicKey(),
      rows: this.rows,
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
    await this.claimA();
    await this.waitForCutoff();
    await this.reclaimB();
    return this.receipt();
  }
}
