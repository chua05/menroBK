// Monitoring rules for lifecycles linked to Historical Planting Records (plantings that predate the system).
//
// The regular aggregate schedule (planting date + 14 days to + 2 years) would already be closed for most
// historical plantings, so a historical lifecycle's window opens when it is registered. The window length
// below is the only schedule assumption and is kept here so a MENRO policy decision can replace it.
//
// Coverage is deliberately NOT decided here. Each field assessment records how many trees were checked
// (Total Trees Checked vs the record's Total Trees Planted); the existing analytics rules decide how
// full-cohort and partial assessments are used. Do not add a coverage rule here without a MENRO decision.
module.exports = Object.freeze({
  monitoringMethod: "HISTORICAL_FIELD_ASSESSMENT",
  registrationSource: "HISTORICAL_PLANTING_RECORD",
  windowYears: 2,
  coverageMethod: "PENDING_MENRO_DECISION",
});
