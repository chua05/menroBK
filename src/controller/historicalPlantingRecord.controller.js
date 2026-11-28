const service = require("../services/historicalPlantingRecord.service");

const CLIENT_STATUSES = [400, 401, 403, 404, 409, 413, 422, 503];
function respondError(res, error) {
  const status = CLIENT_STATUSES.includes(error.status) ? error.status : 500;
  if (status === 500) console.error("Historical planting record operation failed", { code: error.code || "UNAVAILABLE" });
  return res.status(status).json({ success: false,
    message: status === 500 ? "Historical planting records are temporarily unavailable." : error.message,
    ...(status < 500 && error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
    // Duplicate checks name the matching records so the Admin can review them.
    ...(status === 409 && error.code ? { code: error.code } : {}),
    ...(status === 409 && Array.isArray(error.duplicates) ? { duplicates: error.duplicates } : {}) });
}
function handler(action, successStatus = 200) {
  return async (req, res) => {
    try { return res.status(successStatus).json({ success: true, data: await action(req) }); }
    catch (error) { return respondError(res, error); }
  };
}

module.exports = {
  listOptions: handler(req => service.listOptions(req.user)),
  list: handler(req => service.listHistoricalRecords(req.user, req.query)),
  get: handler(req => service.getHistoricalRecord(req.user, req.params.id)),
  create: handler(req => service.createHistoricalRecord(req.user, req.body), 201),
  update: handler(req => service.updateHistoricalRecord(req.user, req.params.id, req.body)),
  archive: handler(req => service.archiveHistoricalRecord(req.user, req.params.id, req.body)),
  restore: handler(req => service.restoreHistoricalRecord(req.user, req.params.id, req.body)),
  uploadDocuments: handler(req => service.uploadSupportingDocuments(req.user, req.params.id, req.files || [])),
  async downloadDocument(req, res) {
    try { await service.streamSupportingDocument(req.user, req.params.id, req.params.documentId, res); }
    catch (error) { if (res.headersSent) return res.destroy(); return respondError(res, error); }
  },
};
