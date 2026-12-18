# Closeout handoff sample — bounty-round operator to treasury reviewer

This is a worked sample of the moment Claim Close is built for. It is not
operator evidence: no bounty operator or treasury reviewer has used this
handoff yet, and no interviews were run during the build window. The numbers
below are the real Stellar testnet reference run already published in this
repository (`docs/evidence/receipt.json`), so every figure can be re-checked
on Horizon.

## The moment

A bounty round has ended. The operator funded the batch once as claimable
balances with a claim deadline; some recipients claimed, the rest expired
back to the treasury. Now the operator hands the closeout receipt to a
treasury reviewer, who has to make one decision:

- **Release** — close the round: the paid rows stay paid, the recovered rows
  return to the treasury pool, nothing is left outstanding.
- **Hold** — do not close yet: something does not add up, or the on-chain
  evidence for a row is missing or contradicts the receipt.

The reviewer should not have to trust the operator's spreadsheet. The receipt
either proves each row against Horizon or it visibly fails, in two separate
checks that never imply each other:

1. **Books balance** — the receipt arithmetic closes: funded = paid +
   recovered + outstanding, and per-row statuses agree with the amounts.
2. **Testnet evidence verified** — the funding and claim operations fetched
   from Horizon are bound to the receipt: network passphrase, balance IDs,
   claimants, asset and amount, time predicates, and ledger close time
   against the cutoff. Missing evidence stays **Unverified**; contradicting
   evidence is a **mismatch**. Neither passes.

Release requires both. Anything else is a hold.

## Sample handoff message

> To: Treasury reviewer
> From: Bounty-round operator
> Subject: Closeout handoff — bounty round, 25 XLM batch (testnet reference run)
>
> The round is ready for your release/hold decision. Receipt:
> `docs/evidence/receipt.json`, run `2026-12-15T02-16-26-275Z`, cutoff
> `2026-12-15T02:18:08Z`. Re-check it yourself with `npm run verify`; it
> exits nonzero unless both checks below pass.
>
> - Funded once, one transaction, two claimable balances: **25 XLM**
>   (tx `d9d52f3a4e9f34d9aa5e8cfef80daaac07491fd8143e7e0f9eb3381c1412474e`,
>   ledger 6255471)
> - Recipient A claimed before the cutoff: **15 XLM paid**
>   (tx `2d43ba4479641ebcefca1d30fd226851e7da194b4c9e33b2134f4b28a96fa620`,
>   ledger 6255472)
> - Recipient B never claimed; after the cutoff the treasury submitted the
>   recovery claim: **10 XLM recovered**
>   (tx `6a97620e4f6f81ba275f66e505d33ac8a02fdc6d0aaa69a273aefb7f7d0ce4ba`,
>   ledger 6255489)
> - Outstanding: **0 XLM**. Calculated demo fee including setup:
>   0.00006 XLM, reported separately from principal.
>
> Check 1 — Books balance: **yes** (25 = 15 paid + 10 recovered + 0
> outstanding).
> Check 2 — Testnet evidence verified: **yes** (`npm run verify` binds the
> network passphrase, both balance IDs, both claimants, asset/amount, the
> complementary time predicates, and each claim's ledger close time against
> the cutoff).
>
> Decision requested: **release** (close the round) or **hold**, with the
> failing row named if you hold.
>
> — AZU

## Release / hold checklist for the reviewer

Release only if every box is checked. Any unchecked box is a hold, with the
row and reason recorded.

- [ ] Books balance: funded = paid + recovered + outstanding
      (25 = 15 + 10 + 0), fees reported separately, not netted into principal.
- [ ] Evidence status is **verified**, not Unverified and not mismatch:
      `npm run verify` exits 0 against the exact receipt handed over.
- [ ] Each paid row has a `claim_claimable_balance` operation matching its
      balance ID and claimant, closed before the cutoff.
- [ ] Each recovered row has a `claim_claimable_balance` operation matching
      its balance ID with the treasury as claimant, closed at or after the
      cutoff. Recovery is not automatic — confirm the treasury actually
      submitted it.
- [ ] Funding transaction created every row once, with complementary
      predicates: recipient `abs_before` cutoff, treasury
      `not(abs_before)` cutoff, correct asset and amount per row.
- [ ] Network is the one the round was funded on (here: Stellar testnet,
      `Test SDF Network ; September 2015`).
- [ ] Outstanding is 0, or every outstanding row has a named owner and a
      next step before the round closes.
- [ ] Decision recorded: release, or hold with the blocking row/reason.

## What this handoff does not prove

- **Adjacent programs are unproven.** Grants, bonuses, hackathon prizes, and
  recurring contributor payouts have the same shape on paper, but none of
  them has been run through Claim Close. This sample covers one bounty-style
  batch on testnet; it is not evidence those other rounds close the same way.
- **Demand is unvalidated.** The operator/reviewer split is a workflow
  hypothesis. No operator interviews, pilots, or production rounds back it yet.

## Manual limits that stay manual

- Collecting and checking recipient addresses before funding.
- Signing: demo keys are generated in memory; production needs external
  wallet signing per party.
- Triggering recovery after the cutoff — the treasury must submit the claim;
  nothing moves on its own, and an unclaimed row is only *eligible* for
  recovery until it does.
- Everything off Stellar: recipient notifications, tax/KYC, fiat off-ramp,
  and the reviewer's own approval policy.
- Horizon history can be pruned after testnet resets; a receipt whose
  evidence can no longer be fetched drops to Unverified and the round holds
  until fresh proof exists (`npm run replay` mints a new run).

— AZU
