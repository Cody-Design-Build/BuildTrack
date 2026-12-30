import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { workers } from "./workers.ts";
import { setTimeout as delay } from "node:timers/promises";
import { pricing } from "./pricing.ts";

const reviewed = `print('{"lines":[{"rate":"test","unit":"Each","extended_price":"40.00","stale":true,"source_type":"judgment"}]}')`;
test("price tool requires reviewed bytes, validated fields and current access", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "price-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = join(root, "skills/estimating");
  mkdirSync(join(base, "scripts"), { recursive: true });
  mkdirSync(join(base, "rates"));
  const script = join(base, "scripts/price.py");
  writeFileSync(script, "raise Exception()");
  writeFileSync(
    join(base, "rates/policy.json"),
    JSON.stringify({
      markup: { self: 0.5 },
      round_extended_price_up_to: 10,
      stale_after_days: 180,
    }),
  );
  writeFileSync(
    join(base, "rates/rates.csv"),
    "id,typical,unit,source_type,source,as_of\ntest,12,Each,judgment,sample,2020-01-01\n",
  );
  assert.equal(pricing(root), undefined);
  const original = process.env.BUILDTRACK_PRICE_SHA256;
  t.after(() => {
    if (original === undefined) delete process.env.BUILDTRACK_PRICE_SHA256;
    else process.env.BUILDTRACK_PRICE_SHA256 = original;
  });
  process.env.BUILDTRACK_PRICE_SHA256 = createHash("sha256").update(reviewed).digest("hex");
  assert.equal(pricing(root), undefined);
  writeFileSync(script, reviewed);
  const price = pricing(root);
  assert.ok(price);
  const input = { rate: "test", quantity: 3, delivery: "self" };
  for (const change of [
    { rate: "../bad" },
    { quantity: -1 },
    { delivery: "bogus" },
    { path: "other" },
  ])
    await assert.rejects(price({ ...input, ...change }, async () => true));
  await assert.rejects(price(input, async () => false));
  let checks = 0;
  await assert.rejects(price(input, async () => ++checks === 1));
  assert.equal(checks, 2);
  const result = await price(input, async () => true);
  assert.equal(result.extendedPrice, "40.00");
  assert.equal(result.stale, true);
  assert.equal(result.judgment, true);
  assert.doesNotMatch(JSON.stringify(result), /cost|margin|markup|sample/i);
  writeFileSync(join(base, "SKILL.md"), "Synthetic estimation");
  const old = { ...process.env };
  process.env.BUILDTRACK_OPERATIONS = root;
  process.env.BUILDTRACK_PRICE_HELPER = "1";
  const pool = workers(root, true, () => true);
  try {
    const worker = pool.get(crypto.randomUUID());
    const get = async () =>
      JSON.parse(
        (
          await worker.forward("/api", "GET", "", Buffer.alloc(0), () => true)
        ).bytes.toString(),
      );
    const initial = await get();
    const result = await worker.forward(
      "/api/send",
      "POST",
      initial.workspaceId,
      Buffer.from(JSON.stringify({ id: null, text: "Preview test rate" })),
      () => true,
    );
    assert.equal(result.status, 200);
    for (let i = 0; i < 100 && (await get()).sessions[0].running; i++)
      await delay(100);
    assert.equal((await get()).sessions[0].messages[1].text, "40.00");
    assert.equal(
      (await get()).sessions[0].messages[1].activity[0].tool,
      "price_estimate_line",
    );
  } finally {
    await pool.close();
    for (const key of ["BUILDTRACK_OPERATIONS", "BUILDTRACK_PRICE_HELPER"])
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
  }
});
