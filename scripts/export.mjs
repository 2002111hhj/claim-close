// Wrap a receipt in the portable handoff envelope.
// Usage: npm run export -- [input-receipt.json] [output-export.json]
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { exportReceipt, unwrapReceipt } from "../src/export.mjs";

const inputPath = process.argv[2] || "docs/evidence/receipt.json";
const outputPath = process.argv[3] || "docs/evidence/receipt-export.json";
const input = JSON.parse(await readFile(inputPath, "utf8"));
const envelope = exportReceipt(unwrapReceipt(input));
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(envelope, null, 2)}\n`);
console.log(`Wrote ${outputPath} (${envelope.schema})`);
console.log(`Verify it independently with: npm run verify -- ${outputPath}`);
