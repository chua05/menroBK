const assert = require("node:assert/strict");
const test = require("node:test");
const {
  STOCK_STATUS, LIMITED_THRESHOLD_PERCENT, resolveReceivedBaseline, estimateOperationalBaseline,
  resolveStockBaseline, calculateStockStatus, stockStatusForRecord,
} = require("../src/utils/stockStatus.util");

const THREE_STATUSES = ["Available", "Limited", "Out of Stock"];

test("only the three client-approved statuses exist", () => {
  assert.equal(LIMITED_THRESHOLD_PERCENT, 30);
  assert.deepEqual(STOCK_STATUS, { AVAILABLE: "Available", LIMITED: "Limited", OUT_OF_STOCK: "Out of Stock" });
});

test("thresholds against 100 received: > 30% Available, > 0% and <= 30% Limited, 0 Out of Stock", () => {
  assert.equal(calculateStockStatus(100, 100), "Available");
  assert.equal(calculateStockStatus(31, 100), "Available");
  assert.equal(calculateStockStatus(30, 100), "Limited");
  assert.equal(calculateStockStatus(1, 100), "Limited");
  assert.equal(calculateStockStatus(0, 100), "Out of Stock");
});

test("no rounding of percentages", () => {
  assert.equal(calculateStockStatus(2, 7), "Limited");
  assert.equal(calculateStockStatus(3, 10), "Limited");
  assert.equal(calculateStockStatus(4, 10), "Available");
  assert.equal(calculateStockStatus(301, 1000), "Available");
  assert.equal(calculateStockStatus(300, 1000), "Limited");
});

test("zero, missing or invalid current quantity is Out of Stock", () => {
  for (const current of [0, null, undefined, "", -5, "abc"]) {
    assert.equal(calculateStockStatus(current, 100), "Out of Stock");
    assert.equal(calculateStockStatus(current, null), "Out of Stock");
  }
});

test("calculateStockStatus never returns anything but the three statuses", () => {
  for (const total of [null, undefined, 0, -1, 2.5, "x", 5, 10, 100]) {
    for (const current of [0, 1, 5, 9, 11, 100, 150]) {
      assert.ok(THREE_STATUSES.includes(calculateStockStatus(current, total)), `${current}/${total}`);
    }
  }
  // Stock with no usable baseline holds everything it is known to have.
  assert.equal(calculateStockStatus(5, null), "Available");
  assert.equal(calculateStockStatus(11, 10), "Available");
});

test("resolveReceivedBaseline stays the verified historical total only", () => {
  assert.equal(resolveReceivedBaseline({ totalReceivedQuantity: 150, initialQuantity: 100, replenishmentCycle: 2 }), 150);
  assert.equal(resolveReceivedBaseline({ totalReceivedQuantity: "150" }), 150);
  assert.equal(resolveReceivedBaseline({ initialQuantity: 100, currentQuantity: 60, distributedQuantity: 40 }), 100);
  assert.equal(resolveReceivedBaseline({ initialQuantity: 100, currentQuantity: 50, replenishmentCycle: 1 }), null);
  assert.equal(resolveReceivedBaseline({ initialQuantity: 100, currentQuantity: 50, distributedQuantity: 250 }), null);
  assert.equal(resolveReceivedBaseline({ initialQuantity: 100, distributedQuantity: 100 }), null);
  assert.equal(resolveReceivedBaseline({ totalReceivedQuantity: 0 }), null);
  assert.equal(resolveReceivedBaseline({ totalReceivedQuantity: -5 }), null);
  assert.equal(resolveReceivedBaseline({ totalReceivedQuantity: 2.5 }), null);
  assert.equal(resolveReceivedBaseline({}), null);
  assert.equal(resolveReceivedBaseline(null), null);
});

test("estimateOperationalBaseline adds current, distributed and reserved, skipping invalid counters", () => {
  assert.equal(estimateOperationalBaseline({ currentQuantity: 330, distributedQuantity: 80 }), 410);
  assert.equal(estimateOperationalBaseline({ availableQuantity: 20, distributedQuantity: 70, reservedQuantity: 10 }), 100);
  assert.equal(estimateOperationalBaseline({ currentQuantity: 40 }), 40);
  assert.equal(estimateOperationalBaseline({ currentQuantity: 40, distributedQuantity: -10, reservedQuantity: 2.5 }), 40);
  assert.equal(estimateOperationalBaseline({ currentQuantity: 40, distributedQuantity: "x", reservedQuantity: "5" }), 45);
  assert.equal(estimateOperationalBaseline({ currentQuantity: 0, distributedQuantity: 0 }), null);
  assert.equal(estimateOperationalBaseline({ currentQuantity: -3, distributedQuantity: 10 }), null);
  assert.equal(estimateOperationalBaseline({ currentQuantity: 2.5, distributedQuantity: 10 }), null);
  assert.equal(estimateOperationalBaseline(null), null);
});

test("resolveStockBaseline prefers a reliable verified total and labels an estimate", () => {
  assert.deepEqual(resolveStockBaseline({ currentQuantity: 30, totalReceivedQuantity: 100, distributedQuantity: 999 }), { quantity: 100, source: "verified" });
  assert.deepEqual(resolveStockBaseline({ currentQuantity: 330, initialQuantity: 10, replenishmentCycle: 3, distributedQuantity: 80 }), { quantity: 410, source: "estimated" });
  // A stored total below current stock is not reliable for the percentage; it is left untouched, only bypassed.
  assert.deepEqual(resolveStockBaseline({ currentQuantity: 9, totalReceivedQuantity: 5, distributedQuantity: 1 }), { quantity: 10, source: "estimated" });
  assert.deepEqual(resolveStockBaseline({ currentQuantity: 0 }), { quantity: null, source: null });
});

test("legacy batches get one of the three statuses from the estimated baseline", () => {
  const sr = stockStatusForRecord;
  // Restocked batch with no stored total: initial 10, now 330, 80 distributed -> 330 / 410 = 80.5%.
  const restocked = sr({ initialQuantity: 10, currentQuantity: 330, distributedQuantity: 80, replenishmentCycle: 2 });
  assert.equal(restocked.status, "Available");
  assert.equal(restocked.totalReceivedQuantity, null);
  assert.equal(restocked.baselineQuantity, 410);
  assert.equal(restocked.baselineSource, "estimated");
  assert.ok(Math.abs(restocked.remainingPercent - (330 / 410) * 100) < 1e-9);
  // Restocked before replenishmentCycle existed: 100 + 200 received, 250 distributed -> 50 / 300.
  assert.equal(sr({ initialQuantity: 100, currentQuantity: 50, distributedQuantity: 250 }).status, "Limited");
  // Counters account for only 90 of the 100 first received; the estimate is floored at 100 -> exactly 30%.
  assert.equal(sr({ initialQuantity: 100, currentQuantity: 30, distributedQuantity: 60, replenishmentCycle: 1 }).status, "Limited");
  assert.equal(sr({ initialQuantity: 50, currentQuantity: 40, replenishmentCycle: 2 }).status, "Available");
  assert.equal(sr({ currentQuantity: 30, distributedQuantity: 60, reservedQuantity: 10 }).status, "Limited");
  assert.equal(sr({ currentQuantity: 0, initialQuantity: 100, replenishmentCycle: 3 }).status, "Out of Stock");
});

test("stockStatusForRecord shape for a verified baseline", () => {
  assert.deepEqual(stockStatusForRecord({ currentQuantity: 30, totalReceivedQuantity: 100 }), {
    status: "Limited", currentQuantity: 30, totalReceivedQuantity: 100,
    baselineQuantity: 100, baselineSource: "verified", remainingPercent: 30,
  });
  const fallback = stockStatusForRecord({ availableQuantity: 50, distributedQuantity: 50, initialQuantity: 100 });
  assert.equal(fallback.status, "Available");
  assert.equal(fallback.baselineSource, "verified");
  assert.equal(fallback.remainingPercent, 50);
});

test("zero stock is Out of Stock with or without a baseline", () => {
  const zero = stockStatusForRecord({ currentQuantity: 0 });
  assert.deepEqual(zero, { status: "Out of Stock", currentQuantity: 0, totalReceivedQuantity: null, baselineQuantity: null, baselineSource: null, remainingPercent: null });
  assert.equal(stockStatusForRecord({ currentQuantity: 0, totalReceivedQuantity: 100 }).remainingPercent, 0);
  assert.equal(stockStatusForRecord({ currentQuantity: 0, distributedQuantity: 40 }).baselineSource, "estimated");
  assert.equal(stockStatusForRecord(null).status, "Out of Stock");
});

test("verified total below current stock no longer flags a fourth status", () => {
  const over = stockStatusForRecord({ currentQuantity: 9, totalReceivedQuantity: 5 });
  assert.equal(over.status, "Available");
  assert.equal(over.totalReceivedQuantity, 5);
  assert.equal(over.baselineSource, "estimated");
});

test("status after distribution and restock follows the quantities", () => {
  const sr = (r) => stockStatusForRecord(r).status;
  const batch = { initialQuantity: 100, totalReceivedQuantity: 100, currentQuantity: 100, distributedQuantity: 0 };
  assert.equal(sr(batch), "Available");
  assert.equal(sr({ ...batch, currentQuantity: 31, distributedQuantity: 69 }), "Available");
  assert.equal(sr({ ...batch, currentQuantity: 30, distributedQuantity: 70 }), "Limited");
  assert.equal(sr({ ...batch, currentQuantity: 0, distributedQuantity: 100 }), "Out of Stock");
  assert.equal(sr({ ...batch, currentQuantity: 100, distributedQuantity: 100, totalReceivedQuantity: 200, replenishmentCycle: 1 }), "Available");
  assert.equal(sr({ initialQuantity: 10, replenishmentCycle: 1, currentQuantity: 10, distributedQuantity: 40 }), "Limited");
});

test("an empty current quantity falls back to the available quantity", () => {
  assert.equal(stockStatusForRecord({ currentQuantity: "", availableQuantity: 20, totalReceivedQuantity: 100 }).status, "Limited");
  assert.equal(stockStatusForRecord({ currentQuantity: null, availableQuantity: 40, totalReceivedQuantity: 100 }).status, "Available");
  assert.equal(stockStatusForRecord({ currentQuantity: "", availableQuantity: "" }).status, "Out of Stock");
});

test("an estimated total received never falls below a reliable initial received quantity", () => {
  // 100 received, 5 remaining, distribution counters missing: 5% remaining, not 100%.
  for (const record of [
    { initialQuantity: 100, currentQuantity: 5 },
    { initialQuantity: 100, currentQuantity: 5, availableQuantity: 5, distributedQuantity: null, reservedQuantity: undefined },
    { initialQuantity: 100, currentQuantity: 5, distributedQuantity: "", replenishmentCycle: 1 },
  ]) {
    const result = stockStatusForRecord(record);
    assert.equal(result.status, "Limited");
    assert.equal(result.baselineQuantity, 100);
    assert.equal(result.baselineSource, "estimated");
    assert.equal(result.remainingPercent, 5);
    // The estimate is never presented as historical receiving data.
    assert.equal(result.totalReceivedQuantity, null);
  }
  assert.equal(estimateOperationalBaseline({ initialQuantity: 100, currentQuantity: 5 }), 100);
  assert.deepEqual(resolveStockBaseline({ initialQuantity: 100, currentQuantity: 5 }), { quantity: 100, source: "estimated" });
});

test("the initial-quantity floor keeps the exact 30% thresholds", () => {
  assert.equal(stockStatusForRecord({ initialQuantity: 100, currentQuantity: 30 }).status, "Limited");
  assert.equal(stockStatusForRecord({ initialQuantity: 100, currentQuantity: 31 }).status, "Available");
  assert.equal(stockStatusForRecord({ initialQuantity: 100, currentQuantity: 0 }).status, "Out of Stock");
  // Partial counters still below the initial receipt: 20 + 10 = 30 counted, 100 received -> 20%.
  assert.equal(stockStatusForRecord({ initialQuantity: 100, currentQuantity: 20, distributedQuantity: 10 }).baselineQuantity, 100);
  assert.equal(stockStatusForRecord({ initialQuantity: 100, currentQuantity: 20, distributedQuantity: 10 }).status, "Limited");
});

test("the initial-quantity floor never lowers a larger estimate and ignores an unreliable initial quantity", () => {
  // Restocked legacy batch whose counters exceed the first receipt keeps the counter estimate.
  assert.equal(estimateOperationalBaseline({ initialQuantity: 10, currentQuantity: 330, distributedQuantity: 80, replenishmentCycle: 2 }), 410);
  for (const initialQuantity of [0, -5, 2.5, "x", "", null, undefined]) {
    assert.equal(estimateOperationalBaseline({ initialQuantity, currentQuantity: 5 }), 5, String(initialQuantity));
  }
  // No valid stock on hand: still no estimate, whatever the initial quantity.
  assert.equal(estimateOperationalBaseline({ initialQuantity: 100, currentQuantity: -1 }), null);
  assert.equal(estimateOperationalBaseline({ initialQuantity: 100, currentQuantity: 2.5 }), null);
});
