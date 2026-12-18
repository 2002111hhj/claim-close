# Claim Close

Closing a bounty round: when the deadline passes, Claim Close hands the operator one closeout receipt that reconciles every row against Stellar. The handoff artifact for the round is `docs/evidence/receipt.json` plus the browser closeout page, which shows funded, paid, recovered, and outstanding amounts and the transaction behind each row.

Batch grant and bounty payouts on Stellar, funded once as claimable balances with a claim deadline. At expiry an unclaimed row becomes ELIGIBLE for recovery — it is not automatic; the treasury must submit the recovery claim. Every row ends with a receipt tied to a Horizon transaction.

![Closeout: 25 funded = 15 paid + 10 recovered](docs/proof/closeout.svg)

## Two verification states

Claim Close keeps two separate checks, and neither implies the other:

- **Books balance** — the receipt arithmetic closes: funded equals paid plus recovered plus outstanding, and per-row statuses agree with the amounts.
- **Testnet evidence verified** — funding and claim operations are fetched from Horizon and bound to the receipt: network passphrase, balance IDs, claimants, asset and amount, and ledger close time against the cutoff. Missing evidence stays Unverified; contradicting evidence is a mismatch.

`npm run verify` checks both against `docs/evidence/receipt.json` and exits nonzero unless both pass. `npm run replay` also runs this evidence check on its fresh run before exiting 0.

## Who uses it

A community grant, bounty, or hackathon-prize operator who already has recipient Stellar addresses, pays in periodic batches, and needs to close a funding round without chasing unclaimed money in a spreadsheet. Market fit is a hypothesis from the workflow, not validated demand: no operator interviews were run during the build window.

## What Claim Close adds

Stellar's own docs show a one-recipient timed claim with treasury reclaim. Claim Close turns that primitive into a batch closeout: one atomic funding transaction for every row, complementary recipient/treasury predicates per row, and a reconciliation layer that refuses to mark any row paid or recovered without a matching on-chain claim operation (balance ID plus claimant). Rows without confirming evidence stay Unverified. The operator gets one receipt that either adds up or visibly fails.

## What still requires manual work

- Collecting and checking recipient addresses before funding.
- Signing: demo keys are generated in memory; production needs external wallet signing per party.
- Triggering recovery after the cutoff (the treasury must submit the claim; nothing moves on its own).
- Anything off Stellar: notifications to recipients, tax/KYC, fiat off-ramp.

## The problem

Grant and bounty operators fund a batch of payouts. Some recipients never claim. Closing the round means chasing leftovers across a spreadsheet and reconciling who was actually paid against who should get the money back. There is no per-row proof that a payout either landed or was recovered.

## What it does

- Funds a batch once in a single Stellar transaction as claimable balances, one per row.
- Each row names two claimants with complementary time predicates: the recipient can claim before the cutoff, the treasury can claim at or after it. The predicates are mutually exclusive and the balance can only be consumed once.
- After the cutoff, the treasury recovers every unclaimed row with a claim operation of its own.
- Writes a receipt entry per row tied to a Horizon transaction. Reconciliation refuses to mark a row paid or recovered without a matching claim operation (balance ID plus claimant), so a row cannot be closed on a guess.
- Reports the calculated demo fee, including setup (BASE_FEE × operations, including account creation), separately from the principal amounts.

## Reference run

Verified live on Stellar testnet, 2026-12-15. Cutoff `2026-12-15T02:18:08Z`. Balance IDs are in `docs/evidence/receipt.json`.

| Step | Amount | Transaction | Ledger |
| --- | --- | --- | --- |
| Funding tx (two `create_claimable_balance` ops, 15 and 10) | 25 XLM | `d9d52f3a4e9f34d9aa5e8cfef80daaac07491fd8143e7e0f9eb3381c1412474e` | 6255471 |
| Recipient A claims before cutoff | 15 XLM | `2d43ba4479641ebcefca1d30fd226851e7da194b4c9e33b2134f4b28a96fa620` | 6255472 |
| Treasury recovers unclaimed Recipient B after cutoff | 10 XLM | `6a97620e4f6f81ba275f66e505d33ac8a02fdc6d0aaa69a273aefb7f7d0ce4ba` | 6255489 |

Calculated demo fee, including setup: 600 stroops, reported separately from the 25 XLM funded. The fee is BASE_FEE × 6 operations: two account creations (setup), two claimable-balance creations (funding), and two claims.

## How to run

Requires Node 24 (engines `>=22.12`). No env vars or secrets.

```
npm ci
npm run demo
```

`npm run demo` serves the browser operator view at http://127.0.0.1:4173/ with a zero-dependency Node static server (`scripts/demo.mjs`; set `PORT` to change the port). The page is a single self-contained file, `public/index.html`, with no external scripts, styles, or fonts, so it also opens directly from disk. It shows the reference-run receipt from `docs/evidence/receipt.json`: funded, paid, recovered, and outstanding as big numbers with a split bar, one row per recipient with balance ID and claim transaction, the funding transaction, the cutoff, and the calculated demo fee, including setup, reported separately.

The amounts and statuses on the page are editable on purpose. Change one and the books stop balancing in place, and the evidence state drops back to Unverified until re-checked: the rows no longer add up to the funded 25 XLM, or the status no longer matches who actually claimed on-chain. “Show a failing example” does this for you; “Reset to receipt” restores the receipt values. Each transaction has a Horizon link and a “Check on Horizon” button that queries Horizon live; if Horizon cannot be reached the page says Unverified rather than guessing.

```
npm run verify
```

`npm run verify` checks both verification states — books balance and testnet evidence verified — against `docs/evidence/receipt.json`, and exits nonzero unless both pass.

```
npm run replay
```

`npm run replay` is a headless full run: Friendbot funds a fresh treasury, creates two recipients, funds the batch, Recipient A claims, waits for the cutoff, the treasury recovers Recipient B, and the receipt JSON is printed. It takes about 2 minutes with the default 90s claim window. Set `CLAIM_WINDOW_SECONDS` to change the window. Set `WRITE_EVIDENCE=1` to write `docs/evidence/receipt.json`. Before exiting 0 it runs the evidence check on its fresh run; the process exits nonzero if reconciliation or evidence fails.

```
npm run negative
```

`npm run negative` runs the rejection cases live on testnet with fresh identities: premature treasury reclaim, wrong claimant, double claim, late recipient claim, and an over-balance funding attempt must all be rejected by Horizon with result codes captured to `docs/evidence/negative-cases.json`; the valid claim and recovery in the same run must succeed. It takes about 90 seconds and exits nonzero if any expectation fails. Over-balance here means requesting a claimable balance larger than the treasury's spendable balance — that is, the treasury balance minus base reserves locked per live claimable balance and fees; case e requests 1,000,000 XLM from a ~10,000 XLM treasury. Live evidence status for the negative cases: run live on 2026-12-19, 7/7 cases passed (5 rejections with Horizon result codes, valid claim and recovery succeeded); full record in `docs/evidence/negative-cases.json`.

`npm test` runs the receipt, operator-view reconciliation (including tamper cases), demo-server, and evidence-verification regression tests (for example: totals balance but an operation is mismatched, and evidence verification must fail). Test output is published in `docs/evidence/unit-tests.txt`.

Needs outbound access to npm, `horizon-testnet.stellar.org`, and `friendbot.stellar.org`. `HORIZON_URL` is optional.

## Verify on testnet

Each transaction is on Horizon:

```
https://horizon-testnet.stellar.org/transactions/<hash>
```

Paste the three hashes from the table above. You will see the funding transaction create two claimable balances, Recipient A's claim on the 15 XLM balance, and the treasury's claim on the 10 XLM balance after the cutoff. `npm run verify` does the same check against `docs/evidence/receipt.json` and binds network passphrase, balance IDs, claimants, asset and amount, and ledger close time to the cutoff.

## Why Stellar

Claimable balances are native, so the batch needs no custom contract. Time predicates are part of the balance itself, and a balance can only be consumed once, which makes the recipient-before and treasury-after split enforceable at the protocol level. All rows go out in one atomic funding transaction. Stellar docs already show a one-recipient timed reclaim; Claim Close adds batch closeout and per-row reconciliation that refuses to mark a row paid or recovered without a matching claim operation (balance ID plus claimant).

## Status

- CLI replay and receipt: verified on testnet (reference run above).
- Browser operator view: done. `npm run demo` serves `public/index.html`, the closeout receipt with an editable tamper check and live Horizon lookups. Screenshots are in `docs/proof/`.
- Evidence verification (`npm run verify`): done; checks both states and exits nonzero unless both pass.
- Demo video: `docs/proof/claim-close-demo.mp4` (90s, captioned, muted-readable). Screenshots in `docs/proof/`.
- Negative live evidence: `docs/evidence/negative-cases.json` (2026-12-19 run, 7/7 passed).
- Not yet done: the DoraHacks BUIDL submission itself.

## Limits

- Testnet only.
- Demo keys are generated in memory per run. Production needs external signing.
- Fixed two-row scenario.
- Test XLM only.
- Horizon history may be pruned after network resets. `npm run replay` mints fresh proof each time.

## License

MIT. See [LICENSE](LICENSE).
