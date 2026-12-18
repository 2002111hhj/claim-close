import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parsePayoutCsv, MAX_CSV_ROWS } from "../src/csv.mjs";

test("sample CSV has a judge-editable third row", async () => {
  const rows = parsePayoutCsv(
    await readFile(new URL("../examples/payouts.csv", import.meta.url), "utf8")
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[2], {
    id: "C",
    label: "Judge row",
    recipient: "demo",
    amount: "7",
    outcome: "paid",
  });
});

test("CSV accepts quoted labels and external recovered rows", () => {
  const address = "G" + "A".repeat(55);
  const rows = parsePayoutCsv(
    `label,recipient,amount,outcome\n"Grant, spring",${address},2.5,recovered\n`
  );
  assert.equal(rows[0].label, "Grant, spring");
  assert.equal(rows[0].recipient, address);
});

test("CSV rejects bad header, duplicates, amounts, outcomes and row overflow", () => {
  assert.throws(() => parsePayoutCsv("a,b,c,d\nx,demo,1,paid\n"), /expected header/);
  assert.throws(
    () => parsePayoutCsv("label,recipient,amount,outcome\nA,demo,1,paid\nA,demo,2,paid\n"),
    /duplicate label/
  );
  assert.throws(
    () => parsePayoutCsv("label,recipient,amount,outcome\nA,demo,1.00000001,paid\n"),
    /amount must be positive/
  );
  assert.throws(
    () => parsePayoutCsv("label,recipient,amount,outcome\nA,demo,1,pending\n"),
    /outcome must be/
  );
  const many = [
    "label,recipient,amount,outcome",
    ...Array.from({ length: MAX_CSV_ROWS + 1 }, (_, i) => `R${i},demo,1,paid`),
  ].join("\n");
  assert.throws(() => parsePayoutCsv(many), /too many rows/);
});

test("CSV paid row cannot pretend replay can sign for an external address", () => {
  const address = "G" + "B".repeat(55);
  assert.throws(
    () => parsePayoutCsv(`label,recipient,amount,outcome\nA,${address},1,paid\n`),
    /needs recipient "demo"/
  );
});
