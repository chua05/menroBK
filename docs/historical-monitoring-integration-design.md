# Historical Planting Records and Survival Monitoring — Integration Design (Task 7)

Status: design written before implementation. Base: backend `11c7b38`, frontend `fac11dc` (Task 5 stacked on
origin/main, which already contains backend `5983525` and frontend `50b4ded`).

## 1. What exists today

### 1.1 Historical Planting Record (`historicalPlantingRecords/{HPR-YYYY-NNN}`)
Written only by `historicalPlantingRecord.service.js` (`createHistoricalRecord`, `updateHistoricalRecord`,
archive/restore, document upload). Fields relevant to monitoring:

| Monitoring reference need | Existing field (reused, not duplicated) |
|---|---|
| Planting record identification | `historicalRecordId` (= doc id, `HPR-YYYY-NNN`), `recordType: "HISTORICAL"`, `recordStatus` |
| Planting site | `plantingSite { id, siteId, siteName }` (resolved server-side from `siteId`) |
| Barangay / location | `barangay` (from the site, never from the client) |
| Planting date | `originalPlantingDate` (YYYY-MM-DD, not future, ≥ 1900) |
| Coordinates / geometry | `coordinates { latitude, longitude }` or `null` (from the site); polygon stays on the site |
| Species and quantity per species | `treesPlanted[] { treeName, scientificName, inCatalog, quantity }` (Task 5: inventory species only) |
| Total planted | `totalTreesPlanted` (sum, verified server-side) |
| Supporting documentation | `supportingDocuments[]` (private storage), `sourceOfInformation`, `existingReferences[]` |
| Monitoring link | `monitoringLifecycleId`, `monitoringNumber` (`MON-YYYY-NNN`) |

### 1.2 Planting event / regular planting reports
Regular plantings are `plantingReports` (+ `plantingContributions`) whose lifecycles are registered from the
report. Historical records never create or modify planting reports, requests, distributions or inventory.

### 1.3 Monitoring lifecycle (`monitoringRecords/{deterministic id}`)
`historicalMonitoringLifecycle.service.js` registers **one** lifecycle per eligible record in the **same
transaction** as the record save (id = `lifecycleId("", "historical:<recordId>", "", "")`, so a second
lifecycle for the same record is impossible). It copies cohort facts (`historicalRecordId`, site, barangay,
`treesPlanted` breakdown, `quantityPlanted`, `authoritativePlantingDate`) and starts
`monitoringStatus/condition: "Not Yet Monitored"`, `history: []`. Its window opens at **registration**
(`startMonitoringDate` = save date, `monitoringEndDate` = +2 years, `config/historicalMonitoring.js`).

Eligibility (`historicalMonitoringEligibility`): `recordType HISTORICAL`, `recordStatus Recorded`, a planting
site, whole positive `totalTreesPlanted`, a valid `originalPlantingDate`.

### 1.4 Field assessment (observation) model
`monitoring.service.createHistoricalMonitoringObservation` appends an entry to `lifecycle.history` built by the
shared `buildObservationEntry` (same structure as planting-report observations): `monitoredDate`,
`totalMonitored`, `healthyCount`, `damagedCount`, `deadCount`, `survivingCount`, `survivalRate`,
`mortalityRate`, `condition`, `maturityStatus`, `remarks`, `cohortQuantityAtObservation`,
`isFullCohortAssessment`, **mandatory original geotagged photo** (EXIF GPS, site polygon/tolerance check,
image-hash duplicate guard, private evidence), `reviewStatus: "Pending Review"`, revision and audit history.
Rules enforced: Staff only; `1 ≤ total ≤ totalTreesPlanted`; counts whole, ≥ 0, `H + D + Dead = total`;
date not in the future and inside `[startMonitoringDate, monitoringEndDate)` and not before the due date; no
second submission while one is outstanding (`OUTSTANDING_OBSERVATION_EXISTS`); cohort locked once assessed.

Survival policy (code, `monitoring.service.calculateSurvivalRate`):
`survivalRate = round2((healthy + damaged) / totalMonitored × 100)` — damaged-but-living trees survive.

### 1.5 Review / approval and analytics
Staff review (not their own submission) → Admin approve/reject; Staff may return, reporter resubmits.
`isValidatedMonitoringObservation` (workflowVersion 2) is true only for `reviewStatus "Approved"` with
`adminDecision "Approve"`, `adminDecidedBy`, `adminDecidedAt`. `present()` marks a historical lifecycle
`Monitored` and shows its condition only from approved assessments. Analytics (`analytics.service.getDashboard`)
use approved, full-cohort observations of non-archived lifecycles for survival; planted totals come from the
record (`historicalPlantingActivities`), dated by original planting date, with request/distribution-linked
duplicates of regular reports excluded. Monitoring never changes planted totals.

## 2. Access Management matrix (unchanged by this task)

| Action | Admin | Staff | Participant | Enforced by |
|---|---|---|---|---|
| Add / edit / archive / restore historical record, upload its documents | yes | no | no | routes `authorizeRoles("admin")` + service `requireAdmin`; UI `canCreateHistoricalRecords` / `canManageHistoricalRecords` |
| View historical records and documents | yes | yes | no | `authorizeRoles("admin","staff")` + `requireViewer` |
| Submit monitoring observation / historical field assessment | no | yes | no | `POST /api/monitoring` `authorizeRoles("staff")` + service `actorRole === "staff"`; UI `canSubmitHistoricalAssessment` |
| Staff review / return | no | yes (not own) | no | routes + service |
| Approve / reject | yes | no | no | routes + service |
| View monitoring lifecycles | yes | yes | own (regular only) | `GET /api/monitoring` admin/staff |

## 3. Can prior monitoring results be entered on the Add Historical Record form compatibly?

**No.** Storing previously monitored counts as an existing observation entry would:
1. **Grant a new permission** — only Admin may add historical records, and only Staff may submit monitoring
   observations. Creating an observation from the Admin's historical form gives Admin the submit permission
   (and lets the same Admin later approve their own entry, bypassing the Staff-review separation).
2. **Break the evidence requirement** — every observation needs an original geotagged photo verified against
   the site; prior monitoring evidence (old reports, scans) cannot satisfy it, and relaxing it would weaken
   the existing evidence/approval rules the brief says to preserve.
3. **Break the existing window and schedule** — historical observation dates must fall inside the window
   that opens at registration; a pre-registration date is refused, and approved full-cohort entries drive
   `nextMonitoringDate`. Back-dating would introduce a new schedule/sampling rule (explicitly out of scope).
4. **Risk double-counting** — an approved prior entry would enter official survival analytics as if it were
   a field assessment; a parallel "reference-only counts" model is what the caller asked us not to build.

Therefore, per the brief's fallback, this task implements the **"no recorded monitoring data" marker** plus
only what is compatible, and leaves recorded survival results to the existing Staff field assessment.

## 4. Proposed data relationship

New fields on the historical record only (no new collection, no new observation type):

| Field | Values | Rules |
|---|---|---|
| `previousMonitoringStatus` | `"NO_RECORDED_MONITORING_DATA"` / `"MONITORED_OUTSIDE_SYSTEM"` | **Required on create**: an Add without it is refused (400, nothing written, no record number reserved); nothing is defaulted, so "no recorded monitoring data" is always an explicit Admin statement. On edit, absent → the stored value is kept (legacy records without the field stay "Not stated"; nothing is back-filled and no choice is forced). Any other value → 400. |
| `previousMonitoringNotes` | text ≤ 1000 | Required with `MONITORED_OUTSIDE_SYSTEM` (who monitored, when, where the results are kept); must be empty with `NO_RECORDED_MONITORING_DATA`. Reference text only: never parsed into counts, never shown as survival. |

Relationships (unchanged): record ⇄ lifecycle via `monitoringLifecycleId` / `historicalRecordId`; lifecycle →
site via `siteId`; species via `treesPlanted` (inventory names); observations live only in `lifecycle.history`
and are created only by Staff through Survival Monitoring.

The marker **does not affect eligibility**: both values register the same Not Yet Monitored lifecycle with
empty history, so the planting stays eligible for future monitoring under the existing rules. Supporting
evidence of prior monitoring uses the record's existing **Supporting Documents** upload (Admin), which is
documentation, not monitoring evidence.

## 5. Form structure (Add / Edit Historical Planting Record, Admin only)

Existing sections 1 Planting Information, 2 Trees Planted, 3 Historical Evidence, documents, references,
remarks — unchanged. New section **"4. Survival Monitoring Information"** placed after section 3:

* **Monitoring Reference** (read-only, derived from fields already on the form — no duplicate inputs): record
  ID (or "Assigned when saved"), planting site, barangay, original planting date, coordinates or "Not recorded
  for this site", species × quantity list, Total Trees Planted, documents selected/attached, and the monitoring
  eligibility outcome ("Registered for Tree Survival Monitoring as Not Yet Monitored when saved" or the missing
  item).
* **Previous Monitoring** (radio): "No recorded monitoring data" / "Monitored before encoding (results kept
  outside this system)". Nothing is pre-selected on Add and a choice is required before saving; when editing an
  older record without a marker it shows "(Not stated)" and is not required unless the Admin selects a value. Conditional **Previous Monitoring Notes** textarea appears only
  for the second choice. Helper text: survival results are recorded by MENRO Staff as field assessments in
  Survival Monitoring and count only after Admin approval.
* **On Edit, linked lifecycle** (read-only): Monitoring ID, Monitoring Status, period, and the **latest
  Admin-approved assessment** (date, trees checked, healthy, damaged (living), dead, coverage, survival rate).
  "Approved" mirrors `isValidatedMonitoringObservation`: workflowVersion ≥ 2, official, `reviewStatus Approved`,
  `adminDecision Approve`, and both `adminDecidedBy` and `adminDecidedAt` recorded. The latest is chosen by
  monitoring date, ties broken by the latest `adminDecidedAt`. The stored `survivalRate` is shown when present;
  only if it is missing is it computed with the same formula. Pending/returned assessments are never shown.

Record details show the Previous Monitoring marker and notes in the Tree Survival Monitoring section, plus the
latest approved assessment's survival rate.

## 6. Validation rules

Implemented here: marker required on create (frontend message and backend 400); marker value allowlist; notes required/forbidden by marker; notes length ≤ 1000; any
monitoring-count fields (`healthyCount`, `totalMonitored`, `monitoredDate`, …) in the historical payload are
refused as unsupported fields (one entry path for observations).
Kept from the existing assessment workflow (covered by tests here, not re-implemented): date not in future;
date not before the window start (which is ≥ the planting date) and not before the due date; no negative or
fractional counts; total ≤ Total Trees Planted; `H + D + Dead = total`; damaged-living counted as surviving;
geotagged evidence; one outstanding assessment at a time; image-hash duplicates refused.

## 7. Write atomicity

The marker is part of `values` written by the existing single `db.runTransaction` that reserves the HPR number,
claims the duplicate key, creates the lifecycle and creates the record (all reads before writes). A failure in
any step (e.g. an inconsistent lifecycle) leaves no record, no lifecycle, no counter change and no key. Edits
use the existing versioned transaction; marker changes are listed in `changedFields` with the edit reason.

## 8. Double-counting prevention

* No observation is created from the historical form, so no survival figure can enter analytics outside the
  Staff-submit → Staff-review → Admin-approve path.
* Deterministic lifecycle id + transactional create → at most one lifecycle per record; `clientSubmissionId`
  retries return the saved record.
* Existing guards stay: one outstanding assessment, image-hash uniqueness, approved-only analytics, archived
  lifecycles excluded, request/distribution-linked historical plantings counted once.

## 9. What will NOT be built

No prior-monitoring counts, survival rates or dates stored on the historical record; no back-dated or
imported observations; no new observation type, status, collection, schedule, sampling or coverage rule; no
Admin observation submission; no change to review/approval or analytics rules; no historical monitoring
timeline or trend chart (reverted earlier); no change to Task 5's inventory-backed Tree Name select.

## 10. Items needing MENRO decision

* Whether pre-system monitoring results should ever be imported as official observations (would need an
  evidence policy for non-geotagged historical reports, an owner role, and a back-dating/scheduling rule).
* The coverage method (`PENDING_MENRO_DECISION`) for partial field assessments — unchanged here.
