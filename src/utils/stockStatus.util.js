// Automatic stock status. The three client-approved statuses are the only ones; none can be set by hand.
const STOCK_STATUS = Object.freeze({
  AVAILABLE: "Available",
  LIMITED: "Limited",
  OUT_OF_STOCK: "Out of Stock",
});

const LIMITED_THRESHOLD_PERCENT = 30;

// Where a batch's percentage baseline came from. "verified" is historical receiving data;
// "estimated" is recalculated from live counters on every read/write and never saved.
const BASELINE_SOURCE = Object.freeze({ VERIFIED: "verified", ESTIMATED: "estimated" });

const isPositiveInteger = (value) =>
  value !== null && value !== undefined && value !== "" &&
  Number.isInteger(Number(value)) && Number(value) > 0;

const isCounter = (value) =>
  value !== null && value !== undefined && value !== "" &&
  Number.isInteger(Number(value)) && Number(value) >= 0;

// Stock on hand: currentQuantity, falling back to availableQuantity when current is blank.
const currentOf = (record) => {
  const current = record?.currentQuantity;
  return current === null || current === undefined || current === "" ? record?.availableQuantity : current;
};

// Verified total ever received for a batch. Never guessed: a restocked legacy record
// without an explicit total has no verified baseline. Only this value may be persisted.
function resolveReceivedBaseline(record) {
  if (!record) return null;
  if (isPositiveInteger(record.totalReceivedQuantity)) return Number(record.totalReceivedQuantity);
  if (isPositiveInteger(record.initialQuantity) && !(Number(record.replenishmentCycle) > 0)) {
    // Restocks before replenishmentCycle existed left no marker, so require exact
    // conservation: available + distributed + reserved === initial.
    const current = currentOf(record);
    const parts = [current, record.distributedQuantity ?? 0, record.reservedQuantity ?? 0].map(Number);
    const valid = current !== undefined && current !== null &&
      parts.every((n) => Number.isInteger(n) && n >= 0);
    if (valid && parts[0] + parts[1] + parts[2] === Number(record.initialQuantity)) {
      return Number(record.initialQuantity);
    }
  }
  return null;
}

// Operational (non-persistent) baseline for legacy batches: current + distributed + reserved,
// counting only counters that are whole, non-negative numbers. Requires a valid current quantity.
// initialQuantity is the historical first receipt (immutable; restocks only add to the total),
// so the estimate is never lower than it: missing counters must not shrink the denominator.
function estimateOperationalBaseline(record) {
  if (!record || !isCounter(currentOf(record))) return null;
  const counted = [currentOf(record), record.distributedQuantity, record.reservedQuantity]
    .filter(isCounter)
    .reduce((sum, value) => sum + Number(value), 0);
  const total = isPositiveInteger(record.initialQuantity)
    ? Math.max(counted, Number(record.initialQuantity))
    : counted;
  return total > 0 ? total : null;
}

// The baseline the percentage is measured against: the verified total when it is reliable
// (at least the stock on hand), otherwise the labelled estimate.
function resolveStockBaseline(record) {
  const verified = resolveReceivedBaseline(record);
  const current = Number(currentOf(record) ?? 0);
  if (verified !== null && !(current > verified)) {
    return { quantity: verified, source: BASELINE_SOURCE.VERIFIED };
  }
  const estimated = estimateOperationalBaseline(record);
  if (estimated !== null) return { quantity: estimated, source: BASELINE_SOURCE.ESTIMATED };
  return { quantity: null, source: null };
}

// Available: > 30% remaining. Limited: > 0% and <= 30%. Out of Stock: nothing on hand.
// Without a usable baseline (or one below the stock on hand), the stock on hand is all that is
// known to have been received, so it counts as 100% remaining.
function calculateStockStatus(currentQuantity, totalReceived) {
  const current = Number(currentQuantity ?? 0);
  if (!(current > 0)) return STOCK_STATUS.OUT_OF_STOCK;
  const total = isPositiveInteger(totalReceived) && Number(totalReceived) >= current
    ? Number(totalReceived)
    : current;
  return current * 100 <= total * LIMITED_THRESHOLD_PERCENT
    ? STOCK_STATUS.LIMITED
    : STOCK_STATUS.AVAILABLE;
}

function stockStatusForRecord(record) {
  const current = Number(currentOf(record) ?? 0);
  const baseline = resolveStockBaseline(record);
  return {
    status: calculateStockStatus(current, baseline.quantity),
    currentQuantity: current,
    // Historical receiving data only; never replaced by the estimate.
    totalReceivedQuantity: resolveReceivedBaseline(record),
    baselineQuantity: baseline.quantity,
    baselineSource: baseline.source,
    remainingPercent: baseline.quantity === null ? null : (current / baseline.quantity) * 100,
  };
}

module.exports = {
  STOCK_STATUS, LIMITED_THRESHOLD_PERCENT, BASELINE_SOURCE,
  resolveReceivedBaseline, estimateOperationalBaseline, resolveStockBaseline,
  calculateStockStatus, stockStatusForRecord,
};
