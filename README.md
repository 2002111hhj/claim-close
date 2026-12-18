# Claim Close

[![CI](https://github.com/2002111hhj/claim-close/actions/workflows/ci.yml/badge.svg)](https://github.com/2002111hhj/claim-close/actions/workflows/ci.yml)

**Judge path, no install:** open the [hosted closeout viewer](https://2002111hhj.github.io/claim-close/) — 25 XLM funded splits into 15 paid + 10 recovered, then **Verify against Stellar** re-fetches the operations from Horizon. **Load altered example** changes Recipient A to 14 XLM and shows the exact mismatch instead of a generic failure.

Closing a bounty round: when the deadline passes, Claim Close hands the operator one closeout receipt that reconciles every row against Stellar. The handoff artifact is an exportable receipt (`claim-close/receipt-export/v1`) plus the browser closeout page. A treasury reviewer can verify the export independently and get a release/hold decision with named blockers.

Batch grant and bounty payouts on Stellar, funded once as claimable balances with a claim deadline. At expiry an unclaimed row becomes ELIGIBLE for recovery — it is not automatic; the treasury must submit the recovery claim. Every row ends with a receipt tied to a Horizon transaction.

![Closeout: 25 funded = 15 paid + 10 recovered](docs/proof/closeout.svg)

![Native timed claim vs Claim Close evidence decision](docs/innovation.svg)

## Two verification states

Claim Close keeps two separate checks, and neither implies the other:

- **Books balance** — the receipt arithmetic closes: funded equals paid plus recovered plus outstanding, and per-row statuses agree with the amounts.
- **Testnet evidence verified** — funding and claim operations are fetched from Horizon and bound to the receipt: network passphrase, balance IDs, claimants, asset and amount, and ledger close time against the cutoff. Missing evidence stays Unverified; contradicting evidence is a mismatch.

`npm run verify` checks both against `docs/evidence/receipt.json`. It also accepts an exported handoff file — `npm run verify -- docs/evidence/receipt-export.json` — with no operator-local files, and prints **READY TO CLOSE (release)** or **HOLD** with the blocking row and reason. Missing evidence is unverified; contradicted evidence is mismatch. `npm run replay` runs the same check on its fresh run before exiting 0.

## Who uses it

The locked buyer is a **bounty-round operator** handing the closeout to a **treasury reviewer**. The decision that changes is concrete: release the round as closed, or hold it because a named row is open, unverified, or mismatched. See the [sample handoff](docs/handoff-sample.md) and the [paired builder benchmark](docs/benchmark.md). Grants and bonuses are adjacent, unproven scenarios. Market fit remains a hypothesis: no operator interviews were run during the build window.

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

`npm run demo` serves the browser operator view at http://127.0.0.1:4173/ with a zero-dependency Node static server (`scripts/demo.mjs`; set `PORT` to change the port). The page is a single self-contained file, `public/index.html` (mirrored to `docs/index.html` for GitHub Pages), with no external scripts, styles, or fonts. Console view answers “Where did the 25 XLM go?” with a proportional 60/40 paid/recovered flow and claim-window timeline; receipt view answers “Can I close this round?” with the two checks side by side and compact proof rows.

“Load altered example” changes Recipient A from 15 to 14 XLM without overwriting the original. Books stop balancing immediately; after **Verify against Stellar**, the affected row shows the exact disagreement: Receipt 14 · Network 15 XLM. If Horizon cannot be reached, the state stays amber Unverified rather than guessing or turning red. The receipt download exports the same `claim-close/receipt-export/v1` envelope the CLI verifies.

```
npm run verify
```

`npm run verify` checks both verification states — books balance and testnet evidence verified — against `docs/evidence/receipt.json`, and exits nonzero unless both pass.

Export the handoff file a reviewer verifies independently:

```
npm run export -- docs/evidence/receipt.json docs/evidence/receipt-export.json
npm run verify -- docs/evidence/receipt-export.json
```

The export carries schema, network, cutoff, totals, per-row operation references, and the nested receipt. The file itself is not proof: verification re-fetches funding and claim operations from Horizon and binds them to the receipt.

```
npm run replay
```

`npm run replay` is a headless full run: Friendbot funds a fresh treasury, creates two recipients, funds the batch, Recipient A claims, waits for the cutoff, the treasury recovers Recipient B, and the receipt JSON is printed. It takes about 2 minutes with the default 90s claim window. Set `CLAIM_WINDOW_SECONDS` to change the window. Set `WRITE_EVIDENCE=1` to write `docs/evidence/receipt.json`. Before exiting 0 it runs the evidence check on its fresh run; the process exits nonzero if reconciliation or evidence fails.

Run a fresh batch from CSV — edit the third row in `examples/payouts.csv` (label, amount, outcome) and follow it from input to on-chain closeout:

```
npm run replay:csv -- examples/payouts.csv --window 45
npm run verify -- docs/evidence/csv-replay-export.json
```

CSV columns are `label,recipient,amount,outcome`; one treasury, test XLM, one cutoff, max 12 rows. `recipient` is a Stellar G-address or `demo` (a fresh testnet account replay can sign for). A paid row needs `demo`, because replay cannot sign for an external recipient; an external address can be a recovered row. Live CSV evidence: 2026-12-19, 32 XLM funded = 22 paid + 10 recovered across three rows, calculated demo fee including setup 900 stroops separate; see `docs/evidence/csv-replay-export.json`.

```
npm run negative
```

`npm run negative` runs the rejection cases live on testnet with fresh identities: premature treasury reclaim, wrong claimant, double claim, late recipient claim, and an over-balance funding attempt must all be rejected by Horizon with result codes captured to `docs/evidence/negative-cases.json`; the valid claim and recovery in the same run must succeed. It takes about 90 seconds and exits nonzero if any expectation fails. Over-balance here means requesting a claimable balance larger than the treasury's spendable balance — that is, the treasury balance minus base reserves locked per live claimable balance and fees; case e requests 1,000,000 XLM from a ~10,000 XLM treasury. Live evidence status for the negative cases: run live on 2026-12-19, 7/7 cases passed (5 rejections with Horizon result codes, valid claim and recovery succeeded); full record in `docs/evidence/negative-cases.json`.

`npm test` runs receipt, operator-view, demo-server, evidence, export/verdict, and CSV tests. CI (`.github/workflows/ci.yml`) does a clean `npm ci`, the full test suite, and a demo smoke check on pinned Node 24 with local fixtures; live Horizon verification is a separate manual job so network flakiness cannot mask a code regression.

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
- Hosted viewer: `docs/index.html` is the same single-file viewer served locally from `public/index.html`; GitHub Pages path is https://2002111hhj.github.io/claim-close/ .
- Export → independent verify: done, including release/hold verdict with named blockers.
- CSV replay: done and run live on testnet (three rows, 32 = 22 + 10).
- CI: clean install + tests + demo smoke on Node 24; live Horizon check is manual/separate.
- Demo video: https://youtu.be/GYz7Egenxis (unlisted, 91s, captioned).
- Negative live evidence: `docs/evidence/negative-cases.json` (2026-12-19 run, 7/7 passed).
- DoraHacks BUIDL: https://dorahacks.io/build/55394 (submitted, under review).

## Limits

- Testnet only.
- Demo keys are generated in memory per run. Production needs external signing.
- Reference viewer is the historical two-row run; CSV replay supports up to 12 rows.
- Test XLM only.
- Horizon history may be pruned after network resets. `npm run replay` mints fresh proof each time.

## License

MIT. See [LICENSE](LICENSE).
