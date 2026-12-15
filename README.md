# Claim Close

Batch grant and bounty payouts on Stellar, funded once as claimable balances with a claim deadline. Unclaimed rows return to the treasury after the cutoff, and every row ends with a receipt tied to a Horizon transaction.

## The problem

Grant and bounty operators fund a batch of payouts. Some recipients never claim. Closing the round means chasing leftovers across a spreadsheet and reconciling who was actually paid against who should get the money back. There is no per-row proof that a payout either landed or was recovered.

## What it does

- Funds a batch once in a single Stellar transaction as claimable balances, one per row.
- Each row names two claimants with complementary time predicates: the recipient can claim before the cutoff, the treasury can claim at or after it. The predicates are mutually exclusive and the balance can only be consumed once.
- After the cutoff, the treasury recovers every unclaimed row with a claim operation of its own.
- Writes a receipt entry per row tied to a Horizon transaction. Reconciliation refuses to mark a row paid or recovered without a matching claim operation (balance ID plus claimant), so a row cannot be closed on a guess.
- Reports fees separately from payout amounts.

## Reference run

Verified live on Stellar testnet, 2026-12-15. Cutoff `2026-12-15T02:18:08Z`. Balance IDs are in `docs/evidence/receipt.json`.

| Step | Amount | Transaction | Ledger |
| --- | --- | --- | --- |
| Funding tx (two `create_claimable_balance` ops, 15 and 10) | 25 XLM | `d9d52f3a4e9f34d9aa5e8cfef80daaac07491fd8143e7e0f9eb3381c1412474e` | 6255471 |
| Recipient A claims before cutoff | 15 XLM | `2d43ba4479641ebcefca1d30fd226851e7da194b4c9e33b2134f4b28a96fa620` | 6255472 |
| Treasury recovers unclaimed Recipient B after cutoff | 10 XLM | `6a97620e4f6f81ba275f66e505d33ac8a02fdc6d0aaa69a273aefb7f7d0ce4ba` | 6255489 |

Fees in the reference run: 600 stroops, reported separately from the 25 XLM funded.

## How to run

Requires Node 24 (engines `>=22.12`). No env vars or secrets.

```
npm ci
npm run replay
```

`npm run replay` is a headless full run: Friendbot funds a fresh treasury, creates two recipients, funds the batch, Recipient A claims, waits for the cutoff, the treasury recovers Recipient B, and the receipt JSON is printed. It takes about 2 minutes with the default 90s claim window. Set `CLAIM_WINDOW_SECONDS` to change the window. Set `WRITE_EVIDENCE=1` to write `docs/evidence/receipt.json`. The process exits nonzero if reconciliation fails.

`npm test` runs the receipt unit tests.

Needs outbound access to npm, `horizon-testnet.stellar.org`, and `friendbot.stellar.org`. `HORIZON_URL` is optional.

## Verify on testnet

Each transaction is on Horizon:

```
https://horizon-testnet.stellar.org/transactions/<hash>
```

Paste the three hashes from the table above. You will see the funding transaction create two claimable balances, Recipient A's claim on the 15 XLM balance, and the treasury's claim on the 10 XLM balance after the cutoff.

## Why Stellar

Claimable balances are native, so the batch needs no custom contract. Time predicates are part of the balance itself, and a balance can only be consumed once, which makes the recipient-before and treasury-after split enforceable at the protocol level. All rows go out in one atomic funding transaction. Stellar docs already show a one-recipient timed reclaim; Claim Close adds batch closeout and per-row reconciliation that refuses to mark a row paid or recovered without a matching claim operation (balance ID plus claimant).

## Status

- CLI replay and receipt: verified.
- Browser operator view: in progress. `npm run demo` is not yet wired, so there is no UI to show. The working path is `npm run replay`.

## Limits

- Testnet only.
- Demo keys are generated in memory per run. Production needs external signing.
- Fixed two-row scenario.
- Test XLM only.
- Horizon history may be pruned after network resets. `npm run replay` mints fresh proof each time.
