const assert = require("node:assert/strict");
const test = require("node:test");

const { buildMonitoringTimeline } = require("../src/utils/monitoringTimeline.util");

const approvedV2 = (overrides = {}) => ({
  workflowVersion: 2, observationType: "official", reviewStatus: "Approved",
  adminDecision: "Approve", adminDecidedBy: "admin-1", adminDecidedAt: "2026-08-02T00:00:00Z",
  ...overrides,
});
const full = (date, healthy, damaged, dead, overrides = {}) => approvedV2({
  monitoredDate: date, healthyCount: healthy, damagedCount: damaged, deadCount: dead,
  totalMonitored: healthy + damaged + dead, cohortQuantityAtObservation: healthy + damaged + dead,
  isFullCohortAssessment: true, ...overrides,
});
const lifecycle = (id, history, overrides = {}) => ({
  id, plantingReportId: `report-${id}`, plantingReportNumber: `PR-${id}`, eventId: "event-1",
  siteId: "site-1", siteName: "Bical Site", barangay: "Bical", species: "Narra",
  quantityPlanted: 100, history, ...overrides,
});

test("empty input gives the empty shape", () => {
  for (const input of [[], undefined, null]) {
    assert.deepEqual(buildMonitoringTimeline(input), {
      points: [], cohorts: [],
      meta: {
        eligibilityRule: "admin-approved full-cohort observations; early excluded",
        officialObservationCount: 0, partialObservationCount: 0, excludedEarlyCount: 0, cohortCount: 0,
      },
    });
  }
});

test("multiple dates per cohort become multiple ascending points with correct survival arithmetic", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-09-01", 70, 10, 20),
    full("2026-07-01", 90, 5, 5),
  ])]);
  assert.deepEqual(result.points, [
    { date: "2026-07-01", healthy: 90, damaged: 5, dead: 5, total: 100, survivalRate: 95, cohortCount: 1, partialObservationCount: 0 },
    { date: "2026-09-01", healthy: 70, damaged: 10, dead: 20, total: 100, survivalRate: 80, cohortCount: 1, partialObservationCount: 0 },
  ]);
  assert.equal(result.meta.officialObservationCount, 2);
  assert.equal(result.meta.cohortCount, 1);
  assert.equal(result.cohorts.length, 1);
  assert.equal(result.cohorts[0].cohortKey, "A");
  assert.equal(result.cohorts[0].label, "PR-A · Bical Site · Narra · Bical");
  assert.deepEqual(result.cohorts[0].points, [
    { date: "2026-07-01", healthy: 90, damaged: 5, dead: 5, total: 100, survivalRate: 95, approvalBasis: "Admin Approved" },
    { date: "2026-09-01", healthy: 70, damaged: 10, dead: 20, total: 100, survivalRate: 80, approvalBasis: "Admin Approved" },
  ]);
});

test("survival rate is rounded to one decimal", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [full("2026-07-01", 1, 1, 1)], { quantityPlanted: 3 })]);
  assert.equal(result.points[0].survivalRate, 66.7);
});

test("two observations of one cohort on the same date count once, keeping the latest", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-07-01", 50, 10, 40, { monitoredAt: "2026-07-01T09:00:00Z" }),
    full("2026-07-01", 80, 10, 10, { monitoredAt: "2026-07-01T15:00:00Z" }),
    full("2026-07-01", 20, 20, 60, { monitoredAt: "2026-07-01T11:00:00Z" }),
  ])]);
  assert.equal(result.points.length, 1);
  assert.deepEqual(result.points[0], { date: "2026-07-01", healthy: 80, damaged: 10, dead: 10, total: 100,
    survivalRate: 90, cohortCount: 1, partialObservationCount: 0 });
  assert.equal(result.meta.officialObservationCount, 1);
});

test("same-date ties without monitoredAt fall back to history position", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-07-01", 50, 10, 40),
    full("2026-07-01", 60, 10, 30),
  ])]);
  assert.equal(result.points[0].healthy, 60);
});

test("same-date ties prefer the later submission time over history position", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-07-01", 50, 10, 40, { monitoredAt: "2026-07-01T10:00:00Z" }),
    full("2026-07-01", 60, 10, 30, { monitoredAt: "2026-07-01T08:00:00Z" }),
  ])]);
  assert.equal(result.points[0].healthy, 50);
});

test("monitoredDate that is an ISO datetime is normalised to the Manila calendar date", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-07-01T20:00:00Z", 50, 10, 40),
  ])]);
  assert.deepEqual(result.points.map((point) => point.date), ["2026-07-02"]);
});

test("monitoredDate that is a Firestore-like Timestamp is normalised", () => {
  const seconds = Date.parse("2026-07-01T20:00:00Z") / 1000;
  const result = buildMonitoringTimeline([lifecycle("A", [
    full({ _seconds: seconds }, 50, 10, 40),
    full({ toDate: () => new Date("2026-08-01T01:00:00Z") }, 60, 10, 30),
  ])]);
  assert.deepEqual(result.points.map((point) => point.date), ["2026-07-02", "2026-08-01"]);
});

test("a missing monitoredDate does not fall back to monitoredAt or createdAt", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full(undefined, 50, 10, 40, { monitoredAt: "2026-07-01T08:00:00Z", createdAt: "2026-07-01T08:00:00Z" }),
  ])]);
  assert.deepEqual(result.points, []);
});

test("legacyCohortKey from the raw record keeps flat docs with and without siteId in separate cohorts", () => {
  const flat = (id, overrides = {}) => ({
    id, legacyFlat: true, participantId: "p-1", plantingReportId: "report-L", eventId: "event-1",
    siteId: "site-1", siteName: "Bical Site", barangay: "Bical", species: "Molave", quantityPlanted: 50,
    monitoringDate: "2026-03-01", healthyCount: 45, damagedCount: 0, deadCount: 5,
    totalMonitored: 50, reviewStatus: "Validated", createdAt: "2026-03-01T08:00:00Z", ...overrides,
  });
  const result = buildMonitoringTimeline([
    flat("legacy-1", { legacyCohortKey: "legacy|p-1|report-L|event-1|" }),
    flat("legacy-2", { legacyCohortKey: "legacy|p-1|report-L|event-1|site-1" }),
  ]);
  assert.equal(result.meta.cohortCount, 2);
  assert.deepEqual(result.cohorts.map((cohort) => cohort.cohortKey).sort(), [
    "legacy|p-1|report-L|event-1|", "legacy|p-1|report-L|event-1|site-1",
  ]);
  assert.equal(result.points[0].cohortCount, 2);
});

test("two cohorts on the same date are summed with cohortCount 2", () => {
  const result = buildMonitoringTimeline([
    lifecycle("A", [full("2026-07-01", 80, 10, 10)]),
    lifecycle("B", [full("2026-07-01", 30, 10, 10)], { quantityPlanted: 50 }),
  ]);
  assert.deepEqual(result.points, [{ date: "2026-07-01", healthy: 110, damaged: 20, dead: 20, total: 150,
    survivalRate: 86.7, cohortCount: 2, partialObservationCount: 0 }]);
  assert.equal(result.meta.cohortCount, 2);
  assert.equal(result.cohorts.length, 2);
});

test("cohorts observed on different dates produce separate points without carry-forward", () => {
  const result = buildMonitoringTimeline([
    lifecycle("A", [full("2026-07-01", 80, 10, 10)]),
    lifecycle("B", [full("2026-08-01", 30, 10, 10)], { quantityPlanted: 50 }),
  ]);
  assert.deepEqual(result.points.map((point) => [point.date, point.total, point.cohortCount]), [
    ["2026-07-01", 100, 1], ["2026-08-01", 50, 1],
  ]);
});

test("early, pending, returned, rejected and incomplete admin decisions are excluded", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-07-01", 100, 0, 0, { observationType: "early" }),
    full("2026-07-02", 100, 0, 0, { reviewStatus: "Pending Review" }),
    full("2026-07-03", 100, 0, 0, { reviewStatus: "Returned for Rechecking" }),
    full("2026-07-04", 100, 0, 0, { reviewStatus: "Rejected", adminDecision: "Reject" }),
    full("2026-07-05", 100, 0, 0, { reviewStatus: "Reviewed", adminDecision: undefined }),
    full("2026-07-06", 100, 0, 0, { adminDecidedBy: undefined }),
    full("2026-07-07", 100, 0, 0, { adminDecidedAt: undefined }),
    { monitoredDate: "2026-07-08", healthyCount: 100, damagedCount: 0, deadCount: 0, totalMonitored: 100, reviewStatus: "Pending" },
    { monitoredDate: "2026-07-09", healthyCount: 100, damagedCount: 0, deadCount: 0, totalMonitored: 100, reviewStatus: "Rejected" },
    full("2026-07-10", 70, 10, 20),
  ])]);
  assert.deepEqual(result.points.map((point) => point.date), ["2026-07-10"]);
  assert.equal(result.meta.officialObservationCount, 1);
  assert.equal(result.meta.excludedEarlyCount, 1);
});

test("an excluded later observation on the same date does not displace an approved one", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-07-01", 80, 10, 10, { monitoredAt: "2026-07-01T08:00:00Z" }),
    full("2026-07-01", 0, 0, 100, { monitoredAt: "2026-07-01T18:00:00Z", reviewStatus: "Pending Review" }),
  ])]);
  assert.equal(result.points[0].healthy, 80);
});

test("an approved partial observation is counted separately and never enters totals", () => {
  const result = buildMonitoringTimeline([
    lifecycle("A", [
      full("2026-07-01", 80, 10, 10),
      approvedV2({ monitoredDate: "2026-08-01", healthyCount: 20, damagedCount: 3, deadCount: 2,
        totalMonitored: 25, cohortQuantityAtObservation: 100, isFullCohortAssessment: false }),
    ]),
    lifecycle("B", [full("2026-08-01", 30, 10, 10)], { quantityPlanted: 50 }),
  ]);
  assert.deepEqual(result.points, [
    { date: "2026-07-01", healthy: 80, damaged: 10, dead: 10, total: 100, survivalRate: 90, cohortCount: 1, partialObservationCount: 0 },
    { date: "2026-08-01", healthy: 30, damaged: 10, dead: 10, total: 50, survivalRate: 80, cohortCount: 1, partialObservationCount: 1 },
  ]);
  assert.equal(result.meta.partialObservationCount, 1);
  assert.equal(result.meta.officialObservationCount, 2);
  assert.deepEqual(result.cohorts.find((cohort) => cohort.cohortKey === "A").points.map((point) => point.date), ["2026-07-01"]);
});

test("a partial-only date is visible with no totals and a null rate", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    approvedV2({ monitoredDate: "2026-08-01", healthyCount: 20, damagedCount: 3, deadCount: 2,
      totalMonitored: 25, isFullCohortAssessment: false }),
  ])]);
  assert.deepEqual(result.points, [{ date: "2026-08-01", healthy: 0, damaged: 0, dead: 0, total: 0,
    survivalRate: null, cohortCount: 0, partialObservationCount: 1 }]);
  assert.deepEqual(result.cohorts, []);
  assert.equal(result.meta.cohortCount, 0);
});

test("a later approved partial on the same date replaces the earlier full one for that date", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full("2026-08-01", 80, 10, 10, { monitoredAt: "2026-08-01T08:00:00Z" }),
    approvedV2({ monitoredDate: "2026-08-01", monitoredAt: "2026-08-01T10:00:00Z", healthyCount: 20,
      damagedCount: 3, deadCount: 2, totalMonitored: 25, isFullCohortAssessment: false }),
  ])]);
  assert.deepEqual(result.points.map((point) => [point.total, point.cohortCount, point.partialObservationCount]), [[0, 0, 1]]);
});

test("full-cohort is decided by the existing helper when the flag is absent", () => {
  const observation = (date, total) => approvedV2({ monitoredDate: date, healthyCount: total, damagedCount: 0,
    deadCount: 0, totalMonitored: total, isFullCohortAssessment: undefined });
  const result = buildMonitoringTimeline([lifecycle("A", [observation("2026-07-01", 100), observation("2026-08-01", 60)])]);
  assert.deepEqual(result.points.map((point) => [point.date, point.cohortCount, point.partialObservationCount]), [
    ["2026-07-01", 1, 0], ["2026-08-01", 0, 1],
  ]);
});

test("an official observation with a zero total produces no point", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    approvedV2({ monitoredDate: "2026-07-01", healthyCount: 0, damagedCount: 0, deadCount: 0,
      totalMonitored: 0, isFullCohortAssessment: true }),
  ])]);
  assert.deepEqual(result.points, []);
  assert.equal(result.meta.officialObservationCount, 0);
});

test("legacy flat docs with the same consolidate key are grouped and use monitoringDate", () => {
  const flat = (id, date, healthy, dead, createdAt, overrides = {}) => ({
    id, participantId: "p-1", plantingReportId: "report-L", eventId: "event-1", siteId: "site-1",
    siteName: "Bical Site", barangay: "Bical", species: "Molave", quantityPlanted: 50,
    monitoringDate: date, healthyCount: healthy, damagedCount: 0, deadCount: dead,
    totalMonitored: healthy + dead, reviewStatus: "Validated", createdAt, ...overrides,
  });
  const result = buildMonitoringTimeline([
    flat("legacy-1", "2026-03-01", 45, 5, "2026-03-01T08:00:00Z"),
    flat("legacy-2", "2026-03-01", 40, 10, "2026-03-01T12:00:00Z"),
    flat("legacy-3", "2026-05-01", 35, 15, "2026-05-01T08:00:00Z"),
    flat("legacy-4", "2026-05-01", 35, 15, "2026-05-01T08:00:00Z", { participantId: "p-2" }),
  ]);
  assert.deepEqual(result.points.map((point) => [point.date, point.healthy, point.total, point.cohortCount]), [
    ["2026-03-01", 40, 50, 1],
    ["2026-05-01", 70, 100, 2],
  ]);
  assert.equal(result.meta.cohortCount, 2);
  const grouped = result.cohorts.find((cohort) => cohort.cohortKey === "legacy|p-1|report-L|event-1|site-1");
  assert.ok(grouped, "legacy cohort key follows consolidateLegacy grouping");
  assert.deepEqual(grouped.points.map((point) => [point.date, point.approvalBasis]), [
    ["2026-03-01", "Legacy Validated"], ["2026-05-01", "Legacy Validated"],
  ]);
});

test("enriched legacy lifecycles flagged legacyFlat are grouped like raw flat docs", () => {
  const enriched = (id, date, createdAt) => ({
    id, legacyFlat: true, participantId: "p-1", plantingReportId: "report-L", eventId: "event-1", siteId: "site-1",
    barangay: "Bical", species: "Molave", quantityPlanted: 50, reviewStatus: "Validated",
    history: [{ id, monitoringDate: date, createdAt, healthyCount: 50, damagedCount: 0, deadCount: 0,
      totalMonitored: 50, reviewStatus: "Validated" }],
  });
  const result = buildMonitoringTimeline([
    enriched("legacy-1", "2026-03-01", "2026-03-01T08:00:00Z"),
    enriched("legacy-2", "2026-03-01", "2026-03-01T09:00:00Z"),
  ]);
  assert.deepEqual(result.points.map((point) => [point.date, point.total, point.cohortCount]), [["2026-03-01", 50, 1]]);
});

test("statusless legacy observations inherit only their own record's validation", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    { monitoredDate: "2026-07-01", healthyCount: 100, damagedCount: 0, deadCount: 0, totalMonitored: 100 },
  ], { reviewStatus: "Reviewed" }), lifecycle("B", [
    { monitoredDate: "2026-07-01", healthyCount: 100, damagedCount: 0, deadCount: 0, totalMonitored: 100 },
  ])]);
  assert.deepEqual(result.points.map((point) => [point.cohortCount, point.total]), [[1, 100]]);
  assert.equal(result.cohorts[0].points[0].approvalBasis, "Legacy Validated");
});

test("observations without a calendar date are left out", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [
    full(undefined, 80, 10, 10),
    full("not-a-date", 80, 10, 10),
  ])]);
  assert.deepEqual(result.points, []);
});

test("barangay, species and site filters scope cohorts", () => {
  const lifecycles = [
    lifecycle("A", [full("2026-07-01", 80, 10, 10)]),
    lifecycle("B", [full("2026-07-01", 30, 10, 10)], { quantityPlanted: 50, barangay: "Calpi",
      species: "Molave", siteId: "site-2", siteName: "Calpi Site" }),
  ];
  const totals = (filters) => buildMonitoringTimeline(lifecycles, filters).points.map((point) => point.total);
  assert.deepEqual(totals({ barangay: "calpi" }), [50]);
  assert.deepEqual(totals({ species: "Narra" }), [100]);
  assert.deepEqual(totals({ site: "site-2" }), [50]);
  assert.deepEqual(totals({ site: "Bical Site" }), [100]);
  assert.deepEqual(totals({ barangay: "All", species: "All", site: "All" }), [150]);
  assert.deepEqual(totals({ barangay: "Nowhere" }), []);
});

test("dateFrom and dateTo bound observation dates inclusively; unset covers all history", () => {
  const lifecycles = [lifecycle("A", [
    full("2019-01-15", 100, 0, 0),
    full("2026-07-01", 80, 10, 10),
    full("2026-08-01", 70, 10, 20),
    full("2026-09-01", 60, 10, 30),
  ])];
  const dates = (filters) => buildMonitoringTimeline(lifecycles, filters).points.map((point) => point.date);
  assert.deepEqual(dates({}), ["2019-01-15", "2026-07-01", "2026-08-01", "2026-09-01"]);
  assert.deepEqual(dates({ dateFrom: "2026-07-01", dateTo: "2026-08-01" }), ["2026-07-01", "2026-08-01"]);
  assert.deepEqual(dates({ dateFrom: "2026-08-02" }), ["2026-09-01"]);
  assert.deepEqual(dates({ dateTo: "2020-01-01" }), ["2019-01-15"]);
});

test("archived lifecycles are ignored", () => {
  const result = buildMonitoringTimeline([lifecycle("A", [full("2026-07-01", 80, 10, 10)], { archived: true })]);
  assert.deepEqual(result.points, []);
});

test("getDashboard adds monitoringTimeline alongside its existing fields", async () => {
  const data = {
    seedlingInventory: [], distributions: [], events: [], plantingContributions: [],
    sites: [{ id: "site-1", siteName: "Bical Site", barangay: "Bical", status: "Active" }],
    plantingReports: [{ id: "report-1", plantingReportNumber: "PR-1", siteId: "site-1", barangay: "Bical",
      species: "Narra", quantityPlanted: 80, verificationStatus: "Approved", eventDate: "2026-06-01" }],
    monitoringRecords: [
      { id: "MON-1", plantingReportId: "report-1", plantingReportNumber: "PR-1", siteId: "site-1",
        barangay: "Bical", species: "Narra", quantityPlanted: 80,
        history: [
          full("2026-07-01", 60, 10, 10),
          full("2026-08-01", 50, 10, 20),
          full("2026-08-01", 0, 0, 80, { reviewStatus: "Pending Review" }),
          full("2026-09-01", 80, 0, 0, { observationType: "early" }),
        ] },
      { id: "flat-1", participantId: "p-1", plantingReportId: "report-L", eventId: "event-1", siteId: "site-1",
        barangay: "Bical", species: "Narra", quantityPlanted: 20, monitoringDate: "2025-01-10",
        createdAt: "2025-01-10T08:00:00Z", healthyCount: 10, damagedCount: 0, deadCount: 10,
        totalMonitored: 20, reviewStatus: "Validated" },
      { id: "flat-2", participantId: "p-1", plantingReportId: "report-L", eventId: "event-1", siteId: "site-1",
        barangay: "Bical", species: "Narra", quantityPlanted: 20, monitoringDate: "2025-01-10",
        createdAt: "2025-01-10T09:00:00Z", healthyCount: 15, damagedCount: 0, deadCount: 5,
        totalMonitored: 20, reviewStatus: "Validated" },
    ],
  };
  const db = { collection: (name) => ({ get: async () => ({ docs: data[name].map((row) => ({ id: row.id, data: () => row })) }) }) };
  const firebasePath = require.resolve("../src/config/firebase");
  require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db } };
  const { getDashboard } = require("../src/services/analytics.service");

  const result = await getDashboard({});
  for (const field of ["summary", "plantingTrend", "survivalTrend", "monitoringConditions", "speciesDistribution",
    "barangaySurvival", "siteMap", "verificationAnalytics", "accountability", "decisionSupport", "options", "meta"]) {
    assert.ok(field in result, `${field} must remain in the dashboard response`);
  }
  assert.equal(result.survivalTrend.length, 6, "the existing monthly trend window is unchanged");
  assert.deepEqual(result.monitoringTimeline.points.map((point) => [point.date, point.total, point.survivalRate, point.cohortCount]), [
    ["2025-01-10", 20, 75, 1],
    ["2026-07-01", 80, 87.5, 1],
    ["2026-08-01", 80, 75, 1],
  ]);
  assert.equal(result.monitoringTimeline.meta.excludedEarlyCount, 1);
  assert.equal(result.monitoringTimeline.meta.cohortCount, 2);

  const scoped = await getDashboard({ dateFrom: "2026-07-15", dateTo: "2026-12-31" });
  assert.deepEqual(scoped.monitoringTimeline.points.map((point) => point.date), ["2026-08-01"]);
  const otherSpecies = await getDashboard({ species: "Molave" });
  assert.deepEqual(otherSpecies.monitoringTimeline.points, []);
});
