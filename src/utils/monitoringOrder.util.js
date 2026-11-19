function dateOnly(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  const date = typeof value?.toDate === "function"
    ? value.toDate()
    : Number.isFinite(value?._seconds ?? value?.seconds)
      ? new Date(Number(value._seconds ?? value.seconds) * 1000)
      : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return /^(\d{4}-\d{2}-\d{2})/.exec(String(value))?.[1] || "";
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dateValue(value) {
  if (!value) return null;
  const date = typeof value?.toDate === "function"
    ? value.toDate()
    : Number.isFinite(value?._seconds ?? value?.seconds)
      ? new Date(Number(value._seconds ?? value.seconds) * 1000)
      : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function observationOrder(entry) {
  return {
    businessDate: dateOnly(entry.monitoredDate || entry.monitoringDate || entry.date),
    submittedAt: dateValue(entry.monitoredAt || entry.createdAt)?.getTime() || 0,
  };
}

function compareObservations(a, b) {
  const left = observationOrder(a);
  const right = observationOrder(b);
  return left.businessDate.localeCompare(right.businessDate) ||
    left.submittedAt - right.submittedAt ||
    Number(a.__historyIndex || 0) - Number(b.__historyIndex || 0);
}

module.exports = { dateOnly, dateValue, observationOrder, compareObservations };
