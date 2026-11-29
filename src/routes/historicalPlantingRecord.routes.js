// Historical Planting Records: MENRO Admin encodes, MENRO Admin and Staff view.
// Separate from /api/planting-reports so the regular reporting workflow is untouched.
const express = require("express");
const multer = require("multer");
const router = express.Router();
router.use(require("../middleware/privateEvidenceResponse.middleware").privateEvidenceResponse);

const controller = require("../controller/historicalPlantingRecord.controller");
const { verifyToken } = require("../middleware/auth.middleware");
const { authorizeRoles } = require("../middleware/role.middleware");
const { uploadConcurrencyGuard, validateAggregateUploadSize, UPLOAD_FORM_LIMITS } = require("../middleware/upload.middleware");
const { uploadLimiter } = require("../middleware/rateLimiter.middleware");
const { evidenceUploadMaintenanceGate } = require("../middleware/evidenceUploadMaintenance.middleware");
const { LIMITS, assertDocumentStorageAvailable } = require("../services/historicalPlantingRecord.service");

// Refuse before reading the multipart body when private storage is not configured.
const documentStorageGate = (req, res, next) => {
  try { assertDocumentStorageAvailable(); return next(); }
  catch (error) { return res.status(error.status || 503).json({ success: false, message: error.message }); }
};

const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { ...UPLOAD_FORM_LIMITS, fileSize: LIMITS.documentBytes, files: LIMITS.documentsPerUpload, parts: LIMITS.documentsPerUpload + 10 },
}).array("documents", LIMITS.documentsPerUpload);

const handleDocumentUpload = (req, res, next) => documentUpload(req, res, error => {
  if (!error) {
    try { validateAggregateUploadSize(req.files); return next(); } catch (aggregateError) { error = aggregateError; }
  }
  const message = error.code === "LIMIT_FILE_SIZE" ? "Each file must not exceed 10 MB."
    : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? `Upload at most ${LIMITS.documentsPerUpload} files using the "documents" field.`
      : error.message || "Failed to process the uploaded files.";
  return res.status(400).json({ success: false, message, fieldErrors: { documents: message } });
});

const viewers = [verifyToken, authorizeRoles("admin", "staff")];
const admin = [verifyToken, authorizeRoles("admin")];

router.get("/options", ...viewers, controller.listOptions);
router.get("/", ...viewers, controller.list);
router.post("/", ...admin, controller.create);
router.get("/:id", ...viewers, controller.get);
router.patch("/:id", ...admin, controller.update);
router.patch("/:id/archive", ...admin, controller.archive);
router.patch("/:id/restore", ...admin, controller.restore);
router.put("/:id/documents", ...admin, evidenceUploadMaintenanceGate, uploadLimiter, uploadConcurrencyGuard, documentStorageGate, handleDocumentUpload, controller.uploadDocuments);
router.get("/:id/documents/:documentId", ...viewers, controller.downloadDocument);

module.exports = router;
