import test from "node:test";
import assert from "node:assert/strict";
import { createDemoServer } from "../scripts/demo.mjs";

test("demo server serves the operator view and refuses traversal", async (t) => {
  const server = createDemoServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/html/);
  const body = await home.text();
  assert.match(body, /Claim Close/);
  assert.match(body, /Books balance/);
  assert.match(body, /Testnet evidence: Unverified/);

  const traversal = await fetch(`${base}/../package.json`);
  assert.notEqual(traversal.status, 200);

  const missing = await fetch(`${base}/nope.html`);
  assert.equal(missing.status, 404);
});
