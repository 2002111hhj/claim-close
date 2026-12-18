import test from "node:test";
import assert from "node:assert/strict";
import { parseHorizonAmount, verifyEvidence, fetchEvidence } from "../src/evidence.mjs";

const NETWORK = "Test SDF Network ; September 2015";
const CUTOFF = 1797301088;
const TREASURY = "GCSY3DOTSSQU7CSWSB4T7GWCUNIUYIZUNO2VQOOMMUK252NV7EJGM3VN";

const FUNDING_HASH = "d9d52f3a4e9f34d9aa5e8cfef80daaac07491fd8143e7e0f9eb3381c1412474e";
const FUNDING_LEDGER = 6255471;

const ROW_A = {
  id: "A",
  label: "row A",
  recipient: "GBDCG67PG4OXF5KXXA27AKSIIBRNGD427XNA37FGJO6F6E2OZRWEHSGP",
  amountStroops: "150000000",
  balanceId:
    "0000000043666e57e1e38e9472f2019d1902b65733067cd758c1acb3c860d41d23bf9ab6",
  status: "paid",
  claim: {
    hash: "2d43ba4479641ebcefca1d30fd226851e7da194b4c9e33b2134f4b28a96fa620",
    ledger: 6255472,
    claimant: "GBDCG67PG4OXF5KXXA27AKSIIBRNGD427XNA37FGJO6F6E2OZRWEHSGP",
  },
};

const ROW_B = {
  id: "B",
  label: "row B",
  recipient: "GANVZOZZ3BIAVUFAVAKZITNG23NUJCTEJOYB4ZCWKM5LCK7GAFAJ5Q5C",
  amountStroops: "100000000",
  balanceId:
    "000000008d0142d5b40a93e8a188bd2b1324d287479045ede5644b76acab1c534b2d95b0",
  status: "recovered",
  claim: {
    hash: "6a97620e4f6f81ba275f66e505d33ac8a02fdc6d0aaa69a273aefb7f7d0ce4ba",
    ledger: 6255489,
    claimant: TREASURY,
  },
};

function makeReceipt() {
  return structuredClone({
    network: NETWORK,
    cutoffUnix: CUTOFF,
    treasury: TREASURY,
    funding: { hash: FUNDING_HASH, ledger: FUNDING_LEDGER },
    rows: [ROW_A, ROW_B],
  });
}

function makeFetched() {
  return structuredClone({
    networkPassphrase: NETWORK,
    funding: {
      tx: {
        hash: FUNDING_HASH,
        successful: true,
        ledger: FUNDING_LEDGER,
        created_at: "2026-12-15T02:16:48Z",
        source_account: TREASURY,
      },
      operations: [
        {
          type: "create_claimable_balance",
          source_account: TREASURY,
          transaction_successful: true,
          asset: "native",
          amount: "15.0000000",
          claimants: [
            {
              destination: ROW_A.recipient,
              predicate: { abs_before_epoch: String(CUTOFF) },
            },
            {
              destination: TREASURY,
              predicate: { not: { abs_before_epoch: String(CUTOFF) } },
            },
          ],
        },
        {
          type: "create_claimable_balance",
          source_account: TREASURY,
          transaction_successful: true,
          asset: "native",
          amount: "10.0000000",
          claimants: [
            {
              destination: ROW_B.recipient,
              predicate: { abs_before_epoch: String(CUTOFF) },
            },
            {
              destination: TREASURY,
              predicate: { not: { abs_before_epoch: String(CUTOFF) } },
            },
          ],
        },
      ],
    },
    claims: {
      [ROW_A.claim.hash]: {
        tx: {
          hash: ROW_A.claim.hash,
          successful: true,
          ledger: ROW_A.claim.ledger,
          created_at: "2026-12-15T02:16:53Z",
          source_account: ROW_A.recipient,
        },
        operations: [
          {
            type: "claim_claimable_balance",
            balance_id: ROW_A.balanceId,
            claimant: ROW_A.recipient,
            source_account: ROW_A.recipient,
            transaction_successful: true,
          },
        ],
      },
      [ROW_B.claim.hash]: {
        tx: {
          hash: ROW_B.claim.hash,
          successful: true,
          ledger: ROW_B.claim.ledger,
          created_at: "2026-12-15T02:18:18Z",
          source_account: TREASURY,
        },
        operations: [
          {
            type: "claim_claimable_balance",
            balance_id: ROW_B.balanceId,
            claimant: TREASURY,
            source_account: TREASURY,
            transaction_successful: true,
          },
        ],
      },
    },
  });
}

test("full matching evidence verifies", () => {
  const { status, problems } = verifyEvidence(makeReceipt(), makeFetched());
  assert.deepEqual(problems, []);
  assert.equal(status, "verified");
});

test("REGRESSION: books balance but claim op balance_id differs -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  fetched.claims[ROW_A.claim.hash].operations[0].balance_id = "deadbeef";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("claim operation claimant is an attacker -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  const attacker = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  fetched.claims[ROW_A.claim.hash].operations[0].claimant = attacker;
  fetched.claims[ROW_A.claim.hash].operations[0].source_account = attacker;
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("funding operation amount wrong -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  fetched.funding.operations[0].amount = "14.0000000";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("paid claim created_at after cutoff -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  // 2026-12-15T02:18:08Z = cutoff + 20s? cutoff 1797301088 -> 2026-12-15T02:18:08Z
  fetched.claims[ROW_A.claim.hash].tx.created_at = "2026-12-15T02:18:08Z";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("recovered claim created_at before cutoff -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  fetched.claims[ROW_B.claim.hash].tx.created_at = "2026-12-15T02:17:00Z";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("fetched claim entry null -> unverified", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  fetched.claims[ROW_A.claim.hash] = null;
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "unverified");
});

test("wrong network passphrase -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  fetched.networkPassphrase = "Public Global Stellar Network ; September 2015";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("funding claimant predicate abs_before_epoch wrong -> mismatch", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  fetched.funding.operations[0].claimants[0].predicate.abs_before_epoch = "1234567890";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "mismatch");
});

test("row status claimable -> unverified", () => {
  const receipt = makeReceipt();
  const fetched = makeFetched();
  receipt.rows[0].status = "claimable";
  const { status } = verifyEvidence(receipt, fetched);
  assert.equal(status, "unverified");
});

test("fetchEvidence with stub fetch serving fixture JSON -> verified", async () => {
  const fetchedFixture = makeFetched();
  const rootJson = { network_passphrase: fetchedFixture.networkPassphrase };
  const byUrl = new Map();
  byUrl.set("/", rootJson);
  byUrl.set(`/transactions/${FUNDING_HASH}`, fetchedFixture.funding.tx);
  byUrl.set(`/transactions/${FUNDING_HASH}/operations?limit=200`, {
    _embedded: { records: fetchedFixture.funding.operations },
  });
  for (const row of [ROW_A, ROW_B]) {
    const c = fetchedFixture.claims[row.claim.hash];
    byUrl.set(`/transactions/${row.claim.hash}`, c.tx);
    byUrl.set(`/transactions/${row.claim.hash}/operations?limit=200`, {
      _embedded: { records: c.operations },
    });
  }
  const fetchFn = async (url) => {
    const path = url.replace("https://horizon-testnet.stellar.org", "");
    if (byUrl.has(path)) {
      return { ok: true, status: 200, json: async () => byUrl.get(path) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const fetched = await fetchEvidence(makeReceipt(), {
    fetchFn,
    attempts: 1,
  });
  const { status } = verifyEvidence(makeReceipt(), fetched);
  assert.equal(status, "verified");
});

test("fetchEvidence with 404 for claim tx -> unverified", async () => {
  const fetchedFixture = makeFetched();
  const rootJson = { network_passphrase: fetchedFixture.networkPassphrase };
  const fetchFn = async (url) => {
    if (url.endsWith("/")) {
      return { ok: true, status: 200, json: async () => rootJson };
    }
    if (url.includes(`/transactions/${FUNDING_HASH}/operations`)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ _embedded: { records: fetchedFixture.funding.operations } }),
      };
    }
    if (url.endsWith(`/transactions/${FUNDING_HASH}`)) {
      return { ok: true, status: 200, json: async () => fetchedFixture.funding.tx };
    }
    // All claim transactions and operations are 404.
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const fetched = await fetchEvidence(makeReceipt(), {
    fetchFn,
    attempts: 1,
  });
  const { status } = verifyEvidence(makeReceipt(), fetched);
  assert.equal(status, "unverified");
});

test("parseHorizonAmount handles decimals and rejects bad input", () => {
  assert.equal(parseHorizonAmount("15.0000000"), 150000000n);
  assert.equal(parseHorizonAmount("0.0000001"), 1n);
  assert.equal(parseHorizonAmount("1.00000001"), null);
  assert.equal(parseHorizonAmount("-5"), null);
  assert.equal(parseHorizonAmount(""), null);
});

test("receipt without funding stays unverified even with matching claims", () => {
  const receipt = makeReceipt();
  receipt.funding = null;
  const result = verifyEvidence(receipt, makeFetched());
  assert.equal(result.status, "unverified");
});

test("missing network passphrase stays unverified, never verified", () => {
  const fetched = makeFetched();
  fetched.networkPassphrase = null;
  const result = verifyEvidence(makeReceipt(), fetched);
  assert.equal(result.status, "unverified");
});
