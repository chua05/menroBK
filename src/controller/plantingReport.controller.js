const {
  createPlantingReport,
  getAllPlantingReports,
  getPlantingReportById,
  getPlantingReportsByParticipantId,
  participantSafeReport,
  participantCanAccessReport,
  approvePlantingReport,
  rejectPlantingReport,
  getPlantingReportVerificationLogs,
  resubmitPlantingReport,
} = require(
  "../services/plantingReport.service"
);
const { finalizeParent } = require("../services/parentPlantingReport.service");

const PARTICIPANT_SECTORS = new Set([
  "Barangay Official", "Volunteer", "Organization Member",
  "Student / School Representative", "Government Employee",
  "Private Sector Representative", "Other",
]);


// --------------------------------
// NORMALIZE UPLOADED PHOTOS
//
// Supports:
//
// New:
// req.files.photos
//
// Temporary backward compatibility:
// req.files.photo
// req.file
// --------------------------------
const getUploadedPlantingPhotos = (
  req
) => {
  const photos = [];

  if (
    Array.isArray(
      req.files?.photos
    )
  ) {
    photos.push(
      ...req.files.photos
    );
  }

  if (
    Array.isArray(
      req.files?.photo
    )
  ) {
    photos.push(
      ...req.files.photo
    );
  }

  if (req.file) {
    photos.push(req.file);
  }

  return photos;
};


// Validation messages shared by submit and resubmit (400 responses).
const SUBMISSION_VALIDATION_ERRORS = [
  "Only released distributions can have planting reports.",
  "Please enter a valid quantity of planted seedlings.",
  "The quantity planted cannot exceed the remaining released seedling quantity.",
  "You are not authorized to submit planting reports for this event.",
  "The linked distribution has an invalid released quantity.",
  "A planting report already exists for this distribution.",
  "Duplicate planting image detected.",
  "Duplicate evidence photos were detected in this submission.",
  "At least one planting evidence photo is required.",
  "A maximum of 10 planting evidence photos is allowed.",
  "The uploaded file is not a valid image.",
  "GPS location metadata was not found in this photo. Please upload the original geotagged photo and try again.",
  "GPS metadata was found but could not be read from this photo. Please upload the original geotagged photo.",
  "This photo contains invalid GPS coordinates. Please upload an original geotagged photo with valid location information.",
  "Screenshot images are not accepted as planting evidence. Please upload the original geotagged photo.",
  "The selected planting site is inactive.",
  "The selected planting site has invalid coordinates.",
  "Selected event does not match the released distribution.",
  "Selected planting site does not match the released distribution.",
  "The selected planting site does not belong to the selected barangay.",
  "A valid planting date is required.",
  "Select a released seedling tree item for this submission.",
  "Seedling tree item has not been released for this event.",
  "Quantity planted exceeds the remaining event allocation.",
  "This planting report has already been finalized.",
  "Latitude must be between -90 and 90.",
  "Longitude must be between -180 and 180.",
  "A valid device location and capture timestamp are required for a photo taken within the system.",
  "Selected planting event was not found.",
  "The selected planting event is archived.",
  "The selected planting event has been cancelled.",
  "The selected planting event is not available for planting reports.",
  "The selected planting event is cancelled, rejected, or unavailable.",
  "The selected planting event has an invalid event date.",
  "Planting reports cannot be submitted before the planting event begins.",
  "Planting event date does not match the selected event.",
  "The selected planting event does not match the selected site and barangay.",
  "The selected planting event does not belong to the selected planting site.",
  "The selected planting event does not belong to the selected barangay.",
  "Your photo is outside the Municipality of Bulan coverage area. Please use a photo taken within Bulan and try again.",
  "Photo capture timestamp is in the future and cannot be verified.",
];


// SUBMIT PLANTING REPORT
const submitPlantingReport = async (
  req,
  res
) => {
  try {
    // Always derive the account identity
    // from the verified Firebase token.
    const participantId =
      req.user.uid;

    const {
      distributionId,
      inventoryId,
      siteId,
      barangay,

      quantityPlanted,
      plantingDate,
      plantingLocation,

      eventId,
      eventName,

      remarks,
      submittedByName,
      submittedBySector,
      submittedByContactNumber,
    } = req.body || {};


    // --------------------------------
    // EVIDENCE PHOTOS
    // --------------------------------
    const photos =
      getUploadedPlantingPhotos(
        req
      );

    if (
      photos.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Please add at least one planting evidence photo before submitting the report.",
      });
    }

    if (
      photos.length > 10
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A maximum of 10 planting evidence photos is allowed.",
      });
    }

    // --------------------------------
    // REQUIRED FIELDS
    // --------------------------------
    if (
      !distributionId ||
      !siteId ||
      !barangay ||
      !eventId ||
      quantityPlanted ===
        undefined ||
      !plantingDate ||
      !plantingLocation ||
      !String(submittedByName || "").trim() ||
      !String(submittedBySector || "").trim() ||
      !String(submittedByContactNumber || "").trim()
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Please complete all required planting report fields.",
      });
    }

    if (!PARTICIPANT_SECTORS.has(String(submittedBySector).trim())) {
      return res.status(400).json({ success: false, message: "Please select a valid sector." });
    }

    if (String(submittedByName).trim().length > 120 || String(submittedByContactNumber).trim().length > 30) {
      return res.status(400).json({ success: false, message: "Submitter information is too long." });
    }

    if (!/^(?:\+63|0)9\d{9}$/.test(String(submittedByContactNumber).replace(/[\s-]/g, ""))) {
      return res.status(400).json({ success: false, message: "Please enter a valid Philippine mobile number." });
    }


    // --------------------------------
    // QUANTITY
    // --------------------------------
    const parsedQuantity =
      Number(quantityPlanted);

    if (
      !Number.isInteger(
        parsedQuantity
      ) ||
      parsedQuantity <= 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Please enter a valid quantity of planted seedlings.",
      });
    }


    // --------------------------------
    // CREATE REPORT
    // --------------------------------
    const report =
      await createPlantingReport(
        {
          distributionId,
          idempotencyKey: req.headers?.["idempotency-key"],
          inventoryId,
          siteId,
          barangay,
          participantId,

          submittedByName: String(submittedByName).trim(),
          submittedBySector: String(submittedBySector).trim(),
          submittedByContactNumber: String(submittedByContactNumber).trim(),

          participantName:
            req.user.fullName || "",

          participantType:
            req.user.userType || "",

          participantBarangay:
            req.user.barangay || "",

          organizationAffiliation:
            req.user.affiliationName ||
            req.user.userTypeDetail ||
            req.user.organization ||
            req.user.barangay ||
            "",

          participantContactNumber:
            req.user.contactNumber || "",

          quantityPlanted:
            parsedQuantity,

          plantingDate,

          plantingLocation,

          eventId:
            eventId || "",

          eventName:
            eventName || "",

          remarks:
            remarks || "",

          evidenceManifest:
            req.body?.evidenceManifest || "",
        },
        photos
      );


    // --------------------------------
    // INFORMATIVE SUCCESS MESSAGE
    // --------------------------------
    const message = "Your planting report has been submitted and is awaiting MENRO Staff verification.";


    return res.status(201).json({
      success: true,
      message,
      data: report,
    });
  } catch (error) {
    if (require("../services/evidenceWorkflow.service").workflowErrorResponse(res, error)) return;
    console.error(
      "Submit planting report error:",
      error
    );

    const notFoundErrors = [
      "Distribution record not found.",
      "Planting site not found.",
    ];

    const validationErrors = SUBMISSION_VALIDATION_ERRORS;

    const statusCode = notFoundErrors.includes(error.message)
      ? 404
      : validationErrors.includes(error.message) || error.message.startsWith("Quantity exceeds the remaining reportable quantity.")
      ? 400
      : 500;

    return res.status(
      statusCode
    ).json({
      success: false,
      message:
        statusCode === 500
          ? "Failed to submit planting report. Please try again."
          : error.message,
    });
  }
};



// PARTICIPANT RESUBMIT A RETURNED (REJECTED) SUBMISSION
// Same multipart fields as POST, plus keptPhotoHashes. Updates the same
// submission record; the response matches POST (the parent report).
const RESUBMIT_NOT_FOUND_ERRORS = [
  "Planting report submission not found.",
  "Planting report not found.",
  "Distribution record not found.",
  "Planting site not found.",
];
const RESUBMIT_VALIDATION_ERRORS = [
  "Seedling request references cannot be changed when resubmitting a planting report.",
  "Kept evidence photos do not match this submission.",
  "Browser camera evidence must be captured within the assigned planting site.",
];

const resubmitReport = async (req, res) => {
  try {
    const {
      quantityPlanted, plantingDate, siteId, barangay, plantingLocation,
      eventId, eventName, remarks, keptPhotoHashes, evidenceManifest,
      distributionId, inventoryId, species,
    } = req.body || {};

    const photos = getUploadedPlantingPhotos(req);
    if (photos.length > 10) {
      return res.status(400).json({ success: false, message: "A maximum of 10 planting evidence photos is allowed." });
    }
    if (!siteId || !barangay || !plantingDate || quantityPlanted === undefined) {
      return res.status(400).json({ success: false, message: "Please complete all required planting report fields." });
    }
    const parsedQuantity = Number(quantityPlanted);
    if (!Number.isInteger(parsedQuantity) || parsedQuantity <= 0) {
      return res.status(400).json({ success: false, message: "Please enter a valid quantity of planted seedlings." });
    }

    const report = await resubmitPlantingReport(req.params.id, req.user.uid, {
      idempotencyKey: req.headers?.["idempotency-key"],
      quantityPlanted: parsedQuantity,
      plantingDate,
      siteId,
      barangay,
      plantingLocation: plantingLocation || "",
      eventId: eventId || "",
      eventName: eventName || "",
      remarks: remarks || "",
      keptPhotoHashes,
      evidenceManifest: evidenceManifest || "",
      distributionId,
      inventoryId,
      species,
    }, photos);

    return res.status(200).json({
      success: true,
      message: "Your corrected planting report has been resubmitted and is awaiting MENRO Staff verification.",
      data: participantSafeReport(report, req.user.uid),
    });
  } catch (error) {
    if (require("../services/evidenceWorkflow.service").workflowErrorResponse(res, error)) return;
    const message = error?.message || "";
    const statusCode = RESUBMIT_NOT_FOUND_ERRORS.includes(message) ? 404
      : message === "You can only correct your own planting report submissions." ? 403
        : message === "Only planting report submissions returned for correction can be resubmitted." ? 409
          : SUBMISSION_VALIDATION_ERRORS.includes(message) || RESUBMIT_VALIDATION_ERRORS.includes(message) ||
            message.startsWith("Quantity exceeds the remaining reportable quantity.") ? 400
            : error?.constructor?.name === "CaptureSessionError" && Number.isInteger(error.status) ? error.status
              : 500;
    if (statusCode === 500) console.error("Resubmit planting report error:", error);
    return res.status(statusCode).json({
      success: false,
      message: statusCode === 500 ? "Failed to resubmit planting report. Please try again." : message,
    });
  }
};

// GET ALL REPORTS
const getPlantingReports = async (
  req,
  res
) => {
  try {
    const {
      verificationStatus,
      participantId,
      distributionId,
    } = req.query;

    if (verificationStatus && ![
      "Awaiting Submission", "Partial", "Fully Reported — Awaiting Review", "Completed",
      "Verified", "Needs Review", "Invalid", "Not Required", "Pending Review", "Accepted", "Rejected",
    ].includes(verificationStatus)) {
      return res.status(400).json({ success: false, message: "Invalid planting report status filter." });
    }

    const reports =
      await getAllPlantingReports({
        verificationStatus,
        participantId,
        distributionId,
      });

    return res.status(200).json({
      success: true,
      data: reports,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      success: false,
      message:
        "Failed to retrieve planting reports.",
    });
  }
};


// GET REPORT BY ID
const getPlantingReport = async (
  req,
  res
) => {
  try {
    const { id } = req.params;

    const report =
      await getPlantingReportById(
        id
      );

    if (req.user.role === "participant" &&
        !(await participantCanAccessReport(report, req.user.uid))) {
      return res.status(404).json({ success: false, message: "Planting report not found." });
    }

    const responseReport = req.user.role === "participant"
      ? participantSafeReport(report, req.user.uid)
      : report;

    return res.status(200).json({
      success: true,
      data: responseReport,
    });
  } catch (error) {
    const expectedError = ["Planting report not found.", "Invalid planting report ID."].includes(error.message);
    if (!expectedError) console.error(error);

    return res.status(error.message === "Planting report not found." ? 404 : expectedError ? 400 : 500).json({
      success: false,
      message: expectedError
        ? error.message
        : "Failed to retrieve planting report.",
    });
  }
};


// GET MY REPORTS
const getMyPlantingReports =
  async (req, res) => {
    try {
      const reports =
        await getPlantingReportsByParticipantId(
          req.user.uid
        );

      return res.status(200).json({
        success: true,
        data: reports,
      });
    } catch (error) {
      console.error(error);

      return res.status(500).json({
        success: false,
        message:
          "Failed to retrieve your planting reports.",
      });
    }
  };

const finalizeReport = async (req, res) => {
  try {
    const report = await finalizeParent(req.params.id, req.user.uid);
    return res.status(200).json({ success: true, message: "Planting report submitted for review.", data: report });
  } catch (error) {
    const expected = ["Planting report not found.", "Only pending planting reports can be submitted for review.",
      "The report has no recorded planting contributions.",
      "Every planting contribution needs evidence photos before finalization.",
      "Requester planting evidence is required before review."].includes(error.message);
    if (!expected) console.error(error);
    return res.status(error.message === "Planting report not found." ? 404 : expected ? 409 : 500).json({
      success: false, message: expected ? error.message : "Failed to finalize planting report.",
    });
  }
};


// STAFF APPROVE REPORT
const approveReport = async (
  req,
  res
) => {
  try {
    const { id } = req.params;

    const approvedBy =
      req.user.uid;

    const {
      remarks = "",
    } = req.body || {};

    if (typeof remarks !== "string") {
      return res.status(400).json({ success: false, message: "Approval remarks must be text." });
    }

    const report =
      await approvePlantingReport(
        id,
        approvedBy,
        remarks,
        req.user.fullName,
        req.user.role
      );

    return res.status(200).json({
      success: true,
      message:
        "Planting report approved successfully.",
      data: report,
    });
  } catch (error) {
    const statusCode = error.message === "Planting report not found."
      ? 404
      : error.message === "Invalid planting report ID."
        ? 400
        : ["Only pending review planting reports can be approved.",
            "Only submissions pending Staff review can be accepted."].includes(error.message)
          ? 409
          : ["New planting report submissions may only be accepted by MENRO Staff.",
              "New planting reports may only be approved by MENRO Staff."].includes(error.message)
            ? 403
          : 500;
    if (statusCode === 500) console.error(error);

    return res.status(
      statusCode
    ).json({
      success: false,
      message: statusCode === 500 ? "Failed to approve planting report." : error.message,
    });
  }
};


// STAFF REJECT REPORT
const rejectReport = async (
  req,
  res
) => {
  try {
    const { id } = req.params;

    const rejectedBy =
      req.user.uid;

    const {
      remarks = "",
    } = req.body || {};

    if (typeof remarks !== "string" || !remarks.trim()) {
      return res.status(400).json({
        success: false,
        message:
          "Please enter a reason for rejecting the planting report.",
      });
    }

    const report =
      await rejectPlantingReport(
        id,
        rejectedBy,
        remarks,
        req.user.fullName,
        req.user.role
      );

    return res.status(200).json({
      success: true,
      message:
        "Planting report rejected successfully.",
      data: report,
    });
  } catch (error) {
    const statusCode = error.message === "Planting report not found."
      ? 404
      : error.message === "Invalid planting report ID."
        ? 400
        : ["Only pending review planting reports can be rejected.",
            "Only submissions pending Staff review can be rejected."].includes(error.message)
          ? 409
          : ["New planting report submissions may only be rejected by MENRO Staff.",
              "New planting reports may only be rejected by MENRO Staff."].includes(error.message)
            ? 403
          : error.message === "Rejection reason is required."
            ? 400
            : 500;
    if (statusCode === 500) console.error(error);

    return res.status(
      statusCode
    ).json({
      success: false,
      message: statusCode === 500 ? "Failed to reject planting report." : error.message,
    });
  }
};


// GET VERIFICATION LOGS
const getVerificationLogs = async (
  req,
  res
) => {
  try {
    const { id } = req.params;

    const logs =
      await getPlantingReportVerificationLogs(
        id
      );

    return res.status(200).json({
      success: true,
      data: logs,
    });
  } catch (error) {
    const statusCode = error.message === "Planting report not found."
      ? 404
      : error.message === "Invalid planting report ID."
        ? 400
        : 500;
    if (statusCode === 500) console.error(error);

    return res.status(
      statusCode
    ).json({
      success: false,
      message: statusCode === 500 ? "Failed to retrieve verification logs." : error.message,
    });
  }
};


module.exports = {
  submitPlantingReport,
  getPlantingReports,
  getPlantingReport,
  getMyPlantingReports,
  finalizeReport,
  approveReport,
  rejectReport,
  resubmitReport,
  getVerificationLogs,
};
