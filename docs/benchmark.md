# Paired builder benchmark — spreadsheet + explorer vs Claim Close

**Builder benchmark, n=1. Not a user study.** One builder ran both methods
back to back on the same batch, on the same machine, against live Horizon
testnet. No operators or reviewers took part, no human spreadsheet time was
measured, and the timings below are wall-clock seconds for scripted checks —
including network latency — not a claim about how long a person takes.

## The task

Same batch for both methods: the published testnet reference run,
**25 XLM funded = 15 paid + 10 recovered, 0 outstanding**, fees 0.00006 XLM
reported separately, cutoff `2026-12-15T02:18:08Z`.

Task: **decide release or hold, and prove each row** — for every row, bind
the spreadsheet/receipt entry to the on-chain operation that settled it
(balance ID, claimant, asset/amount, time predicate, ledger close time
against the cutoff), and state a batch-level verdict.

## Method A — spreadsheet + explorer (manual-equivalent checklist)

Input: [`benchmark-batch.csv`](benchmark-batch.csv) — the same two rows as a
spreadsheet export (row, recipient, amount, status, balance ID, funding tx,
claim tx, claimant, cutoff).

The manual-equivalent checklist was executed from the shell against Horizon,
doing field by field what an operator with a spreadsheet and an explorer
would have to check by eye. Exact steps and fields checked (13 checks):

1. Spreadsheet arithmetic: funded = Σ amounts = 25; paid = 15; recovered =
   10; outstanding = funded − paid − recovered = 0.
2. `GET https://horizon-testnet.stellar.org/` → `network_passphrase` equals
   `Test SDF Network ; September 2015`.
3. `GET /transactions/<funding_tx>` → `successful` is true,
   `operation_count` is 2, `source_account` is the treasury.
4. `GET /transactions/<funding_tx>/operations?limit=200` → per row, exactly
   one `create_claimable_balance` op with matching `amount`, `asset` =
   `native`, and `claimants` containing both the recipient and the treasury.
5. Per row, predicates: recipient `abs_before_epoch` = cutoff epoch;
   treasury `not.abs_before_epoch` = cutoff epoch.
6. Per row, `GET /transactions/<claim_tx>` → `successful` is true; read
   `ledger` and `created_at`.
7. Per row, `GET /transactions/<claim_tx>/operations?limit=200` → exactly
   one `claim_claimable_balance` op with `balance_id` and `claimant`
   matching the sheet.
8. Per row, timing/identity: paid row's claimant is the recipient and
   `created_at` < cutoff; recovered row's claimant is the treasury and
   `created_at` ≥ cutoff.

That is 7 Horizon requests (root, funding tx + operations, claim tx +
operations per row), all sequential, plus the sheet arithmetic. Verdict
rule applied by hand: release only if all 13 checks pass.

## Method B — Claim Close

Input: `docs/evidence/receipt.json` (the same run). One command:

```
npm run verify
```

It reports the two checks separately — Books balance, then Testnet evidence
verified — fetches the same 7 Horizon resources, binds network passphrase,
balance IDs, claimants, asset/amount, predicates, and ledger close times to
the receipt, prints a release/hold verdict with named blockers, and exits
nonzero unless both checks pass.

## Raw timings

Environment: 2026-12-19 04:40 CST (2026-12-18T20:40Z), Linux VM, Node
v24.22.1, npm 10.9.4, Python 3.12.3, live `horizon-testnet.stellar.org`.
Five runs per method, interleaved (A/B order alternated per round as
Claim Close then manual) to spread network drift across both. All ten runs
exited 0 with a release verdict. Wall-clock seconds:

| Run | Claim Close `npm run verify` | Manual-equivalent checklist |
| --- | ---: | ---: |
| 1 | 10.723 | 5.477 |
| 2 | 8.024 | 5.509 |
| 3 | 9.295 | 5.388 |
| 4 | 8.417 | 5.294 |
| 5 | 8.109 | 5.170 |
| **Median** | **8.417** | **5.388** |
| Min–max | 8.024–10.723 | 5.170–5.509 |

**Claim Close was slower on wall time in this benchmark** — about 3.0s
slower at the median. Both methods make the same 7 sequential Horizon
requests, so most of either number is network latency; the gap is npm/Node
startup and fetch overhead on top. At two rows, raw speed is not the win,
and this benchmark does not show one.

What the timing does not capture, honestly in both directions:

- The manual checklist was **scripted by the builder**, who already knew
  exactly which fields to check. Writing that script, and knowing to check
  predicates and balance IDs at all, is the hard part — none of it is in the
  5.4s. A person doing these 13 checks by eye in a spreadsheet and an
  explorer was **not** timed here.
- The Claim Close number includes process startup a reviewer pays once per
  handoff, and its output is a single verdict with named blockers instead
  of 13 lines a person must assemble into a decision.

## Tamper probe (what arithmetic alone misses)

Both inputs were then tampered the same way: row B rewritten as if the
recipient had been paid after the cutoff, totals untouched.

- Spreadsheet arithmetic still passed: 25 = 15 + 10, 0 outstanding. The sheet
  cannot bind a claimant, a balance ID, or a predicate — it only proves its
  own numbers add up.
- The manual-equivalent Horizon checklist caught it: row B `balance_id` +
  `claimant` no longer matched the claim operation, and the
  recovered-by-treasury timing check failed → **HOLD**, exit 1.
- `npm run verify` on the tampered receipt caught it independently: Books
  balance **NO** (paid/recovered row sums no longer equal the totals),
  evidence **mismatch** (paid claim after cutoff; no
  `claim_claimable_balance` op matching balance ID, claimant, and source
  account), verdict **HOLD** with per-row blockers, exit 1.

## What each method can miss

Spreadsheet + explorer:

- Arithmetic closes while evidence is missing, on the wrong network, or
  bound to the wrong balance ID/claimant — the sheet has no opinion.
- Explorer checks are per-transaction; nothing produces a batch verdict, so
  a skipped row or an unchecked predicate looks exactly like a checked one.
- Missing evidence is easy to mistake for verified if "not found" is not
  recorded as its own state.
- The checklist lives in one person's head or script; the reviewer must
  redo it or trust it.

Claim Close:

- Slower than a lean script at this size (measured above); sequential
  Horizon fetches dominate, and it inherits Horizon latency and history
  pruning — pruned evidence drops the batch to Unverified, i.e. hold.
- Only as complete as the receipt handed to it: it binds evidence to the
  receipt, it does not prove the receipt's recipient list was the right
  list, and it cannot check addresses collected off-chain.
- Testnet only, test XLM only; the reference viewer is two rows and CSV replay caps at 12 rows. No production
  signing, notifications, tax/KYC, or fiat off-ramp.
- Adjacent grants/bonuses/prize rounds are unproven; this benchmark covers
  one bounty-style batch shape.

## Bottom line

On this one paired run, both methods reached the correct release verdict and
both caught the tamper — because the manual arm was a builder-written script
encoding the same field checks. The difference Claim Close makes is not
seconds: it is that the checklist, the two separate verdicts (books vs
evidence), the Unverified/mismatch states, and the release/hold decision
ship as one repeatable command the reviewer can run without trusting the
operator's sheet or rebuilding the checks. Whether that matters to real
operators is unvalidated — n=1, builder-run, not a user study.

— AZU
