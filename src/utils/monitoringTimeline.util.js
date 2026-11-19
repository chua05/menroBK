const {
  isValidatedMonitoringObservation,
  isFullCohortObservation,
  monitoringObservationTotal,
  monitoringApprovalBasis,
} = require("./monitoringObservation.util");
const { dateOnly, compareObservations } = require("./monitoringOrder.util");

// Read-only historical timeline of Tree Survival Monitoring observations.
// Eligibility is delegated entirely to the existing monitoring helpers; this
// module only groups, deduplicates and sums what those helpers accept.
const ELIGIBILITY_RULE = "admin-approved full-cohort observations; early excluded";

const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLocaleLowerCase();
const count = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
};
const round1 = (value) => Math.round(value * 10) / 10;

// The actual monitoring date. A plain YYYY-MM-DD passes through; anything else
// converts with the shared dateOnly (Asia/Manila). No monitoredAt/createdAt fallback.
function calendarDate(observation = {}) {
  return dateOnly(observation.monitoredDate || observation.monitoringDate);
}

function isLegacyFlat(lifecycle) {
  if (lifecycle.legacyFlat === true) return true;
  return lifecycle.recordType !== "monitoringLifecycle" && !Array.isArray(lifecycle.history);
}

// Same grouping key as monitoring.service consolidateLegacy.
function cohortKeyFor(lifecycle) {
  if (!isLegacyFlat(lifecycle)) return text(lifecycle.id);
  if (lifecycle.legacyCohortKey) return String(lifecycle.legacyCohortKey);
  return ["legacy", lifecycle.participantId, lifecycle.plantingReportId, lifecycle.eventId, lifecycle.siteId]
    .map((part) => (part === undefined || part === null ? "" : String(part))).join("|");
}

// Same fallback as validatedMonitoringHistory: a flat doc is its own observation.
function sourceHistory(lifecycle) {
  if (Array.isArray(lifecycle.history)) return lifecycle.history;
  return (lifecycle.monitoredDate || lifecycle.monitoringDate || lifecycle.createdAt) ? [lifecycle] : [];
}

function filterActive(value) {
  return Boolean(value) && value !== "All";
}

function matchesScope(lifecycle, filters) {
  if (filterActive(filters.barangay) && key(lifecycle.barangay) !== key(filters.barangay)) return false;
  if (filterActive(filters.species) && key(lifecycle.species) !== key(filters.species)) return false;
  if (filterActive(filters.site) &&
      ![lifecycle.siteId, lifecycle.siteName].some((value) => key(value) === key(filters.site))) return false;
  return true;
}

function inDateRange(date, filters) {
  if (filters.dateFrom && date < filters.dateFrom) return false;
  if (filters.dateTo && date > filters.dateTo) return false;
  return true;
}

function cohortLabel(context, cohortKey) {
  return [context.plantingReportNumber, context.siteName, context.species, context.barangay]
    .map(text).filter(Boolean).join(" · ") || text(context.plantingReportId) || cohortKey;
}

function buildMonitoringTimeline(lifecycles = [], filters = {}) {
  const scope = filters || {};
  const cohorts = new Map();
  let excludedEarlyCount = 0;

  for (const lifecycle of Array.isArray(lifecycles) ? lifecycles : []) {
    if (!lifecycle || lifecycle.archived === true || !matchesScope(lifecycle, scope)) continue;
    const cohortKey = cohortKeyFor(lifecycle);
    const cohort = cohorts.get(cohortKey) || { cohortKey, context: lifecycle, candidates: [], position: 0 };
    cohorts.set(cohortKey, cohort);
    for (const observation of sourceHistory(lifecycle)) {
      const historyIndex = cohort.position;
      cohort.position += 1;
      const date = calendarDate(observation);
      if (!date || !inDateRange(date, scope)) continue;
      if (observation.observationType === "early") {
        excludedEarlyCount += 1;
        continue;
      }
      // Each observation is judged against the record it was stored on, exactly
      // as validatedMonitoringHistory does for that record.
      if (!isValidatedMonitoringObservation(observation, lifecycle)) continue;
      cohort.candidates.push({ date, record: lifecycle, observation,
        ordered: { ...observation, __historyIndex: historyIndex } });
    }
  }

  const byDate = new Map();
  const cohortSeries = [];
  let officialObservationCount = 0;
  let partialObservationCount = 0;

  for (const cohort of cohorts.values()) {
    const latestByDate = new Map();
    const ordered = [...cohort.candidates].sort((a, b) =>
      a.date.localeCompare(b.date) || compareObservations(a.ordered, b.ordered));
    for (const candidate of ordered) latestByDate.set(candidate.date, candidate);

    const points = [];
    for (const [date, { observation, record }] of [...latestByDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const total = monitoringObservationTotal(observation);
      if (total <= 0) continue;
      const bucket = byDate.get(date) || { date, healthy: 0, damaged: 0, dead: 0, total: 0,
        cohortCount: 0, partialObservationCount: 0 };
      byDate.set(date, bucket);
      if (!isFullCohortObservation(observation, record)) {
        bucket.partialObservationCount += 1;
        partialObservationCount += 1;
        continue;
      }
      const healthy = count(observation.healthyCount ?? observation.healthy);
      const damaged = count(observation.damagedCount ?? observation.damaged);
      const dead = count(observation.deadCount ?? observation.dead);
      bucket.healthy += healthy;
      bucket.damaged += damaged;
      bucket.dead += dead;
      bucket.total += total;
      bucket.cohortCount += 1;
      officialObservationCount += 1;
      points.push({ date, healthy, damaged, dead, total,
        survivalRate: round1(((healthy + damaged) / total) * 100),
        approvalBasis: monitoringApprovalBasis(observation, record) });
    }
    if (!points.length) continue;
    const { context } = cohort;
    cohortSeries.push({
      cohortKey: cohort.cohortKey,
      label: cohortLabel(context, cohort.cohortKey),
      plantingReportId: context.plantingReportId || null,
      plantingReportNumber: context.plantingReportNumber || null,
      siteId: context.siteId || null,
      siteName: context.siteName || null,
      barangay: context.barangay || null,
      species: context.species || null,
      points,
    });
  }

  const points = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map((bucket) => ({
    date: bucket.date, healthy: bucket.healthy, damaged: bucket.damaged, dead: bucket.dead, total: bucket.total,
    survivalRate: bucket.total > 0 ? round1(((bucket.healthy + bucket.damaged) / bucket.total) * 100) : null,
    cohortCount: bucket.cohortCount, partialObservationCount: bucket.partialObservationCount,
  }));
  cohortSeries.sort((a, b) => a.label.localeCompare(b.label) || a.cohortKey.localeCompare(b.cohortKey));

  return {
    points,
    cohorts: cohortSeries,
    meta: {
      eligibilityRule: ELIGIBILITY_RULE,
      officialObservationCount,
      partialObservationCount,
      excludedEarlyCount,
      cohortCount: cohortSeries.length,
    },
  };
}

module.exports = { buildMonitoringTimeline, ELIGIBILITY_RULE };
