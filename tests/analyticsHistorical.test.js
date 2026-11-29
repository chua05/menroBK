// Historical Planting Records in the existing planting analytics (Verified Trees Planted, monthly chart, tree summary,
// barangay coverage, site map) — dated by Original Planting Date and never counted twice.
const assert = require("node:assert/strict");
const test = require("node:test");

const historical = (id, overrides) => ({
  id, historicalRecordId: id, recordType: "HISTORICAL", recordStatus: "Recorded",
  plantingSite: { id: "site-2", siteId: "SITE-2024-002", siteName: "Zone 1 Riverbank" }, barangay: "Zone 1 (Poblacion)",
  // Encoded recently; analytics must use the original planting date instead.
  recordedAt: "2026-11-20T02:00:00.000Z", existingReferences: [], ...overrides,
});
const data = {
  seedlingInventory: [], sampleMonitoringVisits: [], verifiedPlantingCohorts: [], monitoringRecords: [],
  distributions: [{ id: "dist-1", requestId: "req-1", status: "Released", plantingSiteId: "site-1", releasedAt: "2026-05-10",
    items: [{ species: "Narra", releasedQuantity: 50 }] }],
  events: [{ id: "event-1", plantingSiteId: "site-1", barangay: "Bical", sourceRequestId: "req-1" }],
  plantingReports: [{ id: "report-1", reportType: "parent", requestId: "req-1", eventId: "event-1", siteId: "site-1", barangay: "Bical",
    quantityPlanted: 50, verificationStatus: "Approved", eventDate: "2026-06-01" }],
  plantingContributions: [{ id: "c1", reportId: "report-1", species: "Narra", quantity: 50, recordedAt: "2026-06-01" }],
  sites: [
    { id: "site-1", siteName: "Bical Site", barangay: "Bical", status: "Active" },
    { id: "site-2", siteName: "Zone 1 Riverbank", barangay: "Zone 1 (Poblacion)", status: "Active" },
  ],
  historicalPlantingRecords: [
    historical("HPR-2026-001", { originalPlantingDate: "2019-06-05", treesPlanted: [{ treeName: "narra", quantity: 30 }, { treeName: "Bakawan", quantity: 20 }], totalTreesPlanted: 50 }),
    historical("HPR-2026-002", { originalPlantingDate: "2018-03-01", treesPlanted: [{ treeName: "Mahogany", quantity: 10 }], totalTreesPlanted: 10,
      existingReferences: [{ type: "request", id: "req-2", number: "REQ-2018-002" }] }),
    // Archived: withdrawn, never counted.
    historical("HPR-2026-003", { recordStatus: "Archived", originalPlantingDate: "2020-01-15", treesPlanted: [{ treeName: "Narra", quantity: 500 }] }),
    // The same planting as report-1 (linked to its request, directly or through its distribution): counted once, from the report.
    historical("HPR-2026-004", { originalPlantingDate: "2026-06-01", treesPlanted: [{ treeName: "Narra", quantity: 50 }], existingReferences: [{ type: "request", id: "req-1" }] }),
    historical("HPR-2026-005", { originalPlantingDate: "2026-06-01", treesPlanted: [{ treeName: "Narra", quantity: 50 }], existingReferences: [{ type: "distribution", id: "dist-1" }] }),
  ],
};

const db = { collection: (name) => ({ get: async () => ({ docs: (data[name] || []).map((row) => ({ id: row.id, data: () => row })) }) }) };
const firebasePath = require.resolve("../src/config/firebase");
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db } };
const { getDashboard } = require("../src/services/analytics.service");

const trend = (result, period) => result.plantingTrend.find((row) => row.period === period)?.count;

test("Verified Trees Planted, the monthly chart and coverage include Recorded historical records by original planting date", async () => {
  const result = await getDashboard({ dateFrom: "2018-01-01", dateTo: "2026-12-31" });
  assert.equal(result.summary.totalTreesPlanted, 50 + 50 + 10, "regular 50 + HPR-001 50 + HPR-002 10; archived and linked duplicates excluded");
  assert.equal(trend(result, "Jun 2019"), 50, "planted in June 2019, not in November 2026 when it was encoded");
  assert.equal(trend(result, "Mar 2018"), 10);
  assert.equal(trend(result, "Jun 2026"), 50, "the regular report alone; HPR-004/005 are not added on top");
  assert.equal(trend(result, "Nov 2026"), 0, "the Recorded At date never counts");
  assert.equal(result.summary.barangaysCovered, 2);
  const zone1 = result.barangaySurvival.find((row) => row.barangay === "Zone 1 (Poblacion)");
  assert.equal(zone1.planted, 60);
  assert.equal(result.siteMap.find((site) => site.id === "site-2").planted, 60);
});

test("tree-name summaries merge historical and regular names; no separate historical rows", async () => {
  const result = await getDashboard({});
  const byName = Object.fromEntries(result.speciesDistribution.map((row) => [row.species, row.planted]));
  assert.equal(byName.Narra, 80, "'narra' from HPR-001 joins the regular Narra row");
  assert.equal(byName.Bakawan, 20);
  assert.equal(byName.Mahogany, 10);
  assert.equal(Object.keys(byName).some((name) => /historical/i.test(name)), false);
  assert.ok(result.options.species.includes("Bakawan"));
  assert.ok(result.options.barangays.includes("Zone 1 (Poblacion)"));
});

test("date, barangay, species and site filters apply to historical records like regular ones", async () => {
  assert.equal((await getDashboard({ dateFrom: "2026-01-01", dateTo: "2026-12-31" })).summary.totalTreesPlanted, 50);
  assert.equal((await getDashboard({ dateFrom: "2019-01-01", dateTo: "2019-12-31" })).summary.totalTreesPlanted, 50);
  assert.equal((await getDashboard({ dateFrom: "2019-06-06", dateTo: "2019-12-31" })).summary.totalTreesPlanted, 0);
  assert.equal((await getDashboard({ barangay: "Zone 1 (Poblacion)" })).summary.totalTreesPlanted, 60);
  assert.equal((await getDashboard({ barangay: "zone 1 poblacion" })).summary.totalTreesPlanted, 60);
  const bakawan = await getDashboard({ species: "Bakawan" });
  assert.equal(bakawan.summary.totalTreesPlanted, 20);
  assert.deepEqual(bakawan.siteMap.map((site) => site.id), ["site-2"]);
  assert.equal((await getDashboard({ site: "site-2" })).summary.totalTreesPlanted, 60);
  assert.equal((await getDashboard({ site: "site-1" })).summary.totalTreesPlanted, 50);
});

test("report counts and release reconciliation stay system-only; meta traces historical figures and exclusions", async () => {
  const result = await getDashboard({});
  assert.equal(result.summary.verifiedPlantingReports, 1, "historical records are not planting reports");
  assert.equal(result.summary.totalSaplingsDistributed, 50);
  assert.deepEqual(result.accountability, { released: 50, verifiedPlanted: 50, difference: 0 });
  assert.equal(result.decisionSupport.verifiedPlantedQuantity, 50);
  assert.equal(result.meta.historicalPlanting.recordCount, 2);
  assert.equal(result.meta.historicalPlanting.treesPlanted, 60);
  assert.deepEqual(result.meta.historicalPlanting.excludedAsAlreadyReported.map((row) => [row.historicalRecordId, row.requestId]),
    [["HPR-2026-004", "req-1"], ["HPR-2026-005", "req-1"]]);
  assert.equal(result.meta.plantingActivityCount, 1 + 3);
});

test("a linked request without a counted regular report keeps the historical record", async () => {
  const saved = data.plantingReports[0].verificationStatus;
  data.plantingReports[0].verificationStatus = "Pending Review";
  try {
    const result = await getDashboard({ dateFrom: "2026-01-01", dateTo: "2026-12-31" });
    assert.equal(result.summary.totalTreesPlanted, 100, "HPR-004 and HPR-005 count while the regular report is not verified");
    assert.deepEqual(result.meta.historicalPlanting.excludedAsAlreadyReported, []);
  } finally { data.plantingReports[0].verificationStatus = saved; }
});

// Tree Survival Monitoring of historical plantings: only approved field assessments reach the survival analytics.
const approvedAssessment = (overrides = {}) => ({ id: "OBS-H1", workflowVersion: 2, observationType: "official", monitoredDate: "2026-10-05",
  totalMonitored: 50, healthyCount: 40, damagedCount: 5, deadCount: 5, cohortQuantityAtObservation: 50, isFullCohortAssessment: true,
  reviewStatus: "Approved", adminDecision: "Approve", adminDecidedBy: "admin-1", adminDecidedAt: "2026-10-06", staffReviewedBy: "staff-2", staffReviewedAt: "2026-10-05", ...overrides });
const historicalLifecycle = (history, overrides = {}) => ({ id: "MON-hist", recordType: "monitoringLifecycle", sourceRecordType: "HISTORICAL",
  historicalRecordId: "HPR-2026-001", plantingReportId: "", siteId: "site-2", siteName: "Zone 1 Riverbank", barangay: "Zone 1 (Poblacion)", species: "",
  quantityPlanted: 50, authoritativePlantingDate: "2019-06-05", startMonitoringDate: "2026-09-01", monitoringEndDate: "2028-09-01",
  monitoringMethod: "HISTORICAL_FIELD_ASSESSMENT", history, ...overrides });

test("approved historical field assessments feed survival, tree condition and survival trend; others do not", async () => {
  const withLifecycle = async (lifecycle) => {
    data.monitoringRecords = [lifecycle];
    try { return await getDashboard({}); } finally { data.monitoringRecords = []; }
  };
  const registered = await withLifecycle(historicalLifecycle([]));
  assert.equal(registered.summary.overallSurvivalRate, null, "a registered, unmonitored lifecycle adds no survival figure");
  assert.deepEqual(registered.monitoringConditions.map((row) => row.count), [0, 0, 0]);

  for (const reviewStatus of ["Pending Review", "Reviewed", "Returned for Rechecking", "Rejected"]) {
    const result = await withLifecycle(historicalLifecycle([approvedAssessment({ reviewStatus, adminDecision: null, adminDecidedBy: null, adminDecidedAt: null })]));
    assert.equal(result.summary.overallSurvivalRate, null, `${reviewStatus} must not count`);
  }

  const approved = await withLifecycle(historicalLifecycle([approvedAssessment()]));
  assert.equal(approved.summary.overallSurvivalRate, 90);
  assert.deepEqual(Object.fromEntries(approved.monitoringConditions.map((row) => [row.condition, row.count])), { Healthy: 40, Damaged: 5, Dead: 5 });
  assert.equal(approved.survivalTrend.find((row) => row.period === "Oct 2026").rate, 90);
  assert.equal(approved.barangaySurvival.find((row) => row.barangay === "Zone 1 (Poblacion)").rate, 90);
  assert.equal(approved.summary.totalTreesPlanted, 110, "monitoring never changes planted totals");

  // Partial coverage follows the existing analytics rule (full-cohort assessments only), unchanged here.
  const partial = await withLifecycle(historicalLifecycle([approvedAssessment({ totalMonitored: 20, healthyCount: 18, damagedCount: 1, deadCount: 1, isFullCohortAssessment: false })]));
  assert.equal(partial.summary.overallSurvivalRate, null);
  const archived = await withLifecycle(historicalLifecycle([approvedAssessment()], { archived: true }));
  assert.equal(archived.summary.overallSurvivalRate, null, "an archived historical record's monitoring leaves the analytics");
});
