const { db } = require("../config/firebase");
const { nextRecordNumber } = require("../utils/recordNumber.util");
const {
  createNotificationInTransaction,
  getRoleRecipientsInTransaction,
} = require("./notification.service");
const { activationState, buildEarlyMonitoringPolicy, shiftCalendarDate } = require("../utils/earlyMonitoring.util");
const { parentForEventInTransaction, reportDetails, normalizeSubmission } = require("./parentPlantingReport.service");

const {
  createVerificationLogInTransaction,
  getVerificationLogsByPlantingReportId,
} = require(
  "./verificationLog.service"
);

const {
  savePlantingPhoto,
  deletePlantingPhoto,
} = require(
  "./fileStorage.service"
);

const {
  Timestamp,
} = require(
  "firebase-admin/firestore"
);

const {
  generateImageHash,
  validateImageBuffer,
  extractImageMetadata,
  isClearlyScreenshot,
} = require(
  "../utils/imageVerification.util"
);

const {
  validatePlantingReport,
} = require(
  "../utils/plantingVerification.util"
);

const {
  calculateDistanceMeters,
  isPointInPolygon,
} = require(
  "../utils/geo.util"
);
const { isPointWithinMunicipality } = require("../config/municipality");


const REPORT_COLLECTION =
  "plantingReports";

const DISTRIBUTION_COLLECTION =
  "distributions";

const SITE_COLLECTION =
  "sites";

const EVENT_COLLECTION =
  "events";
const contributionCollection = db.collection("plantingContributions");
const evidenceHashCollection = db.collection("plantingEvidenceHashes");

const SITE_GPS_TOLERANCE_METERS =
  20;

const MAX_EVIDENCE_PHOTOS =
  10;

const NON_REPORTABLE_EVENT_STATUSES = new Set([
  "cancelled", "canceled", "rejected", "deleted", "archived",
]);

const eventDateValue = (event) => String(
  event?.date || event?.eventDate || event?.startDate || ""
).slice(0, 10);

const eventStartDate = (event) => {
  const date = eventDateValue(event);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const time = /^\d{2}:\d{2}/.test(String(event?.startTime || ""))
    ? String(event.startTime).slice(0, 5)
    : "00:00";
  const value = new Date(`${date}T${time}:00+08:00`);
  return Number.isNaN(value.getTime()) ? null : value;
};

const assertReportableEvent = (event, now = new Date()) => {
  if (event?.archived === true) {
    throw new Error("The selected planting event is archived.");
  }
  const statuses = [event?.status, event?.recordStatus]
    .map((value) => String(value || "").trim().toLowerCase());
  if (statuses.some((status) => NON_REPORTABLE_EVENT_STATUSES.has(status))) {
    throw new Error("The selected planting event is cancelled, rejected, or unavailable.");
  }
  if (!["authorized", "scheduled", "approved", "completed"].includes(statuses[1])) {
    throw new Error("The selected planting event is not available for planting reports.");
  }
  const startsAt = eventStartDate(event);
  // Legacy event records may predate the official date field. They remain
  // reportable, but new/current records are always checked against their date.
  if (!startsAt) return null;
  if (startsAt.getTime() > now.getTime()) {
    throw new Error("Planting reports cannot be submitted before the planting event begins.");
  }
  return eventDateValue(event);
};

const PHOTO_EXIF_LOCATION_SOURCE =
  "Photo Metadata (EXIF)";

const normalizeBarangay = (value) => String(value || "")
  .trim()
  .replace(/Ã±/gi, "n")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase();

const automatedVerificationStatus = (flags) =>
  flags.length === 0 ? "Passed Automated Check" : "Flagged";

const reportCollection =
  db.collection(
    REPORT_COLLECTION
  );

const reportRefFor = (id) => {
  if (typeof id !== "string" || !id.trim() || id.includes("/")) {
    throw new Error("Invalid planting report ID.");
  }
  return reportCollection.doc(id);
};

// Legacy unfinalized records are presented as pending without rewriting Firestore.
const LEGACY_PENDING_STATUSES = [
  "Passed Automated Check",
  "Flagged",
  "Reviewed",
];

const workflowStatus = (status) =>
  LEGACY_PENDING_STATUSES.includes(status)
    ? "Pending Review"
    : status;

const withWorkflowStatus = (doc) => {
  const data = doc.data();
  const rawStatus = String(data.verificationStatus || "").trim();
  const legacyAutomatedStatus = ["Flagged", "Passed Automated Check"]
    .includes(rawStatus)
    ? rawStatus
    : undefined;
  const needsReview = ["Flagged", "Reviewed", "Pending Review"]
    .includes(rawStatus) || data.automatedVerificationStatus === "Flagged";
  const verificationStatus = ["Verified", "Needs Review", "Invalid"].includes(rawStatus)
    ? rawStatus
    : needsReview ? "Needs Review" : "Verified";
  const rawReviewStatus = String(data.staffReviewStatus || rawStatus).trim();
  const staffReviewStatus = ["Not Required", "Pending Review", "Accepted", "Rejected"]
    .includes(data.staffReviewStatus)
    ? data.staffReviewStatus
    : rawReviewStatus === "Rejected" ? "Rejected"
      : ["Approved", "Accepted"].includes(rawReviewStatus) ? "Accepted"
        : verificationStatus === "Verified" ? "Not Required" : "Pending Review";
  return {
    id: doc.id,
    ...data,
    verificationStatus,
    staffReviewStatus,
    ...(data.automatedVerificationStatus === undefined && legacyAutomatedStatus
      ? { automatedVerificationStatus: legacyAutomatedStatus }
      : {}),
  };
};

const participantSafeReport = (report, participantId) => {
  if (report.reportType !== "parent") return report;
  const ownSubmissions = (report.submissions || []).filter(
    (submission) => submission.contributorId === participantId
  );
  const ownLatest = ownSubmissions[ownSubmissions.length - 1] || null;
  return {
    ...report,
    submissions: (report.submissions || []).map((submission) => ({
      ...submission,
      participantContactNumber: submission.contributorId === participantId
        ? submission.participantContactNumber || ""
        : "",
      submittedByContactNumber: submission.contributorId === participantId
        ? submission.submittedByContactNumber || ""
        : "",
    })),
    submittedByName: ownLatest?.submittedByName || ownLatest?.contributorName || "",
    submittedByType: ownLatest?.submittedBySector || ownLatest?.participantUserType || "",
    participantContactNumber: report.participantId === participantId
      ? report.participantContactNumber || ""
      : "",
    organizationAffiliation: ownLatest?.organizationAffiliation || "",
    participantBarangay: ownLatest?.participantBarangay || "",
  };
};

const participantCanAccessReport = async (report, participantId) => {
  if (report.participantId === participantId || (report.submissions || []).some(
    (submission) => submission.contributorId === participantId || submission.participantId === participantId
  )) return true;
  if (!report.eventId) return false;
  const snapshot = await db.collection("eventParticipants").where("eventId", "==", report.eventId).get();
  return snapshot.docs.some((doc) => {
    const participant = doc.data();
    return participant.userId === participantId || participant.participantId === participantId || doc.id === participantId;
  });
};


// --------------------------------
// FIND DUPLICATE IMAGE HASH
//
// Supports:
//
// Legacy reports:
// imageHash
//
// New reports:
// imageHashes[]
// --------------------------------
const findReportByImageHash = async (
  imageHash
) => {
  // Legacy single-photo reports
  const legacySnapshot =
    await reportCollection
      .where(
        "imageHash",
        "==",
        imageHash
      )
      .limit(1)
      .get();

  if (
    !legacySnapshot.empty
  ) {
    const doc =
      legacySnapshot.docs[0];

    return {
      id: doc.id,
      ...doc.data(),
    };
  }


  // New multiple-photo reports
  const multiPhotoSnapshot =
    await reportCollection
      .where(
        "imageHashes",
        "array-contains",
        imageHash
      )
      .limit(1)
      .get();

  if (
    multiPhotoSnapshot.empty
  ) {
    const contributionSnapshot = await contributionCollection
      .where("imageHashes", "array-contains", imageHash).limit(1).get();
    return contributionSnapshot.empty ? null : {
      id: contributionSnapshot.docs[0].id,
      ...contributionSnapshot.docs[0].data(),
    };
  }

  const doc =
    multiPhotoSnapshot.docs[0];

  return {
    id: doc.id,
    ...doc.data(),
  };
};


// --------------------------------
// FIND EXISTING REPORT
// FOR DISTRIBUTION
// --------------------------------
const findReportByDistributionId =
  async (distributionId) => {
    const snapshot =
      await reportCollection
        .where(
          "distributionId",
          "==",
          distributionId
        )
        .limit(1)
        .get();

    if (snapshot.empty) {
      return null;
    }

    const doc =
      snapshot.docs[0];

    return {
      id: doc.id,
      ...doc.data(),
    };
  };


// --------------------------------
// CONVERT DATE TO FIRESTORE
// TIMESTAMP WHEN VALID
// --------------------------------
const toTimestampOrNull = (
  value
) => {
  if (!value) {
    return null;
  }

  const date =
    new Date(value);

  if (
    Number.isNaN(
      date.getTime()
    )
  ) {
    return null;
  }

  return Timestamp.fromDate(
    date
  );
};


// --------------------------------
// SHARED SUBMISSION VALIDATION
//
// Used by create and by the Requester correction (resubmit) path so
// both apply identical distribution, site, event, GPS and photo rules.
// --------------------------------
async function resolveSubmissionContext(data) {
  // --------------------------------
  // 2. GET DISTRIBUTION
  // --------------------------------
  const distributionRef = db
    .collection(
      DISTRIBUTION_COLLECTION
    )
    .doc(
      data.distributionId
    );

  const distributionDoc =
    await distributionRef.get();

  if (
    !distributionDoc.exists
  ) {
    throw new Error(
      "Distribution record not found."
    );
  }

  const distribution =
    distributionDoc.data();


  // --------------------------------
  // 3. VERIFY DISTRIBUTION STATUS
  // --------------------------------
  if (
    distribution.status !==
    "Released"
  ) {
    throw new Error(
      "Only released distributions can have planting reports."
    );
  }

  const distributionItems = Array.isArray(distribution.items)
    ? distribution.items
    : [];
  const selectedDistributionItem = distributionItems.length > 0
    ? distributionItems.find((item) =>
        String(item.inventoryId || "") === String(data.inventoryId || "")) ||
      (distributionItems.length === 1 ? distributionItems[0] : null)
    : null;

  if (distributionItems.length > 0 && !selectedDistributionItem) {
    throw new Error("Select a released seedling tree item for this submission.");
  }

  const plantingDate = data.plantingDate;
  if (typeof plantingDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(plantingDate) ||
      Number.isNaN(Date.parse(`${plantingDate}T00:00:00Z`)) ||
      new Date(`${plantingDate}T00:00:00Z`).toISOString().slice(0, 10) !== plantingDate) {
    throw new Error("A valid planting date is required.");
  }


  // --------------------------------
  // 5. VALIDATE QUANTITY
  // --------------------------------
  const quantityPlanted =
    Number(
      data.quantityPlanted
    );

  const quantityReleased = Number(
    selectedDistributionItem?.releasedQuantity ??
    selectedDistributionItem?.quantity ??
    distribution.totalQuantityReleased ??
    distribution.quantityReleased
  );

  const requestedQuantity = Number(
    selectedDistributionItem?.requestedQuantity ??
    selectedDistributionItem?.quantity ??
    distribution.requestedQuantity ??
    quantityReleased
  );

  if (
    !Number.isInteger(
      quantityPlanted
    ) ||
    quantityPlanted <= 0
  ) {
    throw new Error(
      "Please enter a valid quantity of planted seedlings."
    );
  }

  if (
    !Number.isInteger(
      quantityReleased
    ) ||
    quantityReleased <= 0
  ) {
    throw new Error(
      "The linked distribution has an invalid released quantity."
    );
  }

  // --------------------------------
  // 6. ONE REPORT PER DISTRIBUTION
  // --------------------------------
  const existingDistributionReport =
    await findReportByDistributionId(
      data.distributionId
    );

  if (existingDistributionReport && !distribution.eventId) {
    throw new Error(
      "A planting report already exists for this distribution."
    );
  }


  // --------------------------------
  // 7. GET REGISTERED
  // PLANTING SITE
  // --------------------------------
  const siteRef = db
    .collection(
      SITE_COLLECTION
    )
    .doc(
      data.siteId
    );

  const siteDoc =
    await siteRef.get();

  if (!siteDoc.exists) {
    throw new Error(
      "Planting site not found."
    );
  }

  const site =
    siteDoc.data();

  if (!normalizeBarangay(data.barangay) ||
      normalizeBarangay(site.barangay) !== normalizeBarangay(data.barangay)) {
    throw new Error(
      "The selected planting site does not belong to the selected barangay."
    );
  }

  if (
    site.status === "inactive"
  ) {
    throw new Error(
      "The selected planting site is inactive."
    );
  }

  const siteLatitude =
    Number(
      site.latitude
    );

  const siteLongitude =
    Number(
      site.longitude
    );

  if (
    Number.isNaN(
      siteLatitude
    ) ||
    siteLatitude < -90 ||
    siteLatitude > 90 ||
    Number.isNaN(
      siteLongitude
    ) ||
    siteLongitude < -180 ||
    siteLongitude > 180
  ) {
    throw new Error(
      "The selected planting site has invalid coordinates."
    );
  }

  const savedCoverageRadiusMeters = Number(
    site.coverageRadiusMeters
  );
  const hasSavedCoverageRadius =
    Number.isFinite(savedCoverageRadiusMeters) &&
    savedCoverageRadiusMeters > 0;
  const hasLegacySitePolygon =
    !hasSavedCoverageRadius &&
    Array.isArray(site.polygon) &&
    site.polygon.length >= 3;


  
// VALIDATE EVENT RELATIONSHIP
let linkedEvent = null;

const submittedEventId = String(data.eventId || distribution.eventId || "").trim();
const isOriginalRequester = distribution.participantId === data.participantId;
if (distribution.eventId && submittedEventId !== distribution.eventId) {
  throw new Error("Selected event does not match the released distribution.");
}

if (submittedEventId) {
  const eventRef = db
    .collection(
      EVENT_COLLECTION
    )
    .doc(
      submittedEventId
    );

  const eventDoc =
    await eventRef.get();

  if (!eventDoc.exists) {
    throw new Error(
      "Selected planting event was not found."
    );
  }

  linkedEvent =
    eventDoc.data();

  if (linkedEvent.sourceRequestId && linkedEvent.sourceRequestId !== distribution.requestId) {
    throw new Error("Selected event does not match the released distribution.");
  }

  if (distribution.plantingSiteId && distribution.plantingSiteId !== data.siteId) {
    throw new Error("Selected planting site does not match the released distribution.");
  }

  const officialEventDate = assertReportableEvent(linkedEvent);
  if (officialEventDate && plantingDate !== officialEventDate) {
    throw new Error("Planting event date does not match the selected event.");
  }

  const eventSiteId =
    String(
      linkedEvent.plantingSiteId ||
        ""
    );

  if (
    eventSiteId !==
    String(data.siteId)
  ) {
    throw new Error(
      "The selected planting event does not belong to the selected planting site."
    );
  }

  const eventBarangay = normalizeBarangay(linkedEvent.barangay);
  const siteBarangay = normalizeBarangay(site.barangay);

  if (
    eventBarangay !==
    siteBarangay
  ) {
    throw new Error(
      "The selected planting event does not belong to the selected barangay."
    );
  }

}

if (!linkedEvent?.sourceRequestId && quantityPlanted > quantityReleased) {
  throw new Error(`Quantity exceeds the remaining reportable quantity. Only ${quantityReleased} trees remain available for reporting.`);
}

  return { distribution, selectedDistributionItem, plantingDate, quantityPlanted, quantityReleased, requestedQuantity, site, siteLatitude, siteLongitude, savedCoverageRadiusMeters, hasSavedCoverageRadius, hasLegacySitePolygon, linkedEvent, submittedEventId, isOriginalRequester };
}

async function prepareEvidencePhotos(data, evidenceFiles, context) {
  const { site, siteLatitude, siteLongitude, savedCoverageRadiusMeters, hasSavedCoverageRadius,
    hasLegacySitePolygon, submittedEventId } = context;
  const preparedPhotos = [];

  // Never trust client/device coordinates as planting-photo evidence.
  const locationSource = PHOTO_EXIF_LOCATION_SOURCE;

  const captureEvidence = await require("./evidenceCaptureSession.service").resolveSubmissionEvidence({
    actorId: data.participantId,
    workflow: "planting-report",
    binding: { siteId: data.siteId, eventId: submittedEventId, distributionId: data.distributionId },
    files: evidenceFiles,
    manifest: data.evidenceManifest,
  });

  const submissionHashes =
    new Set();
  const verificationTimestamp = Timestamp.now();

  for (let fileIndex = 0; fileIndex < evidenceFiles.length; fileIndex += 1) {
    const file = evidenceFiles[fileIndex];
    const browserCapture = captureEvidence[fileIndex];
    // Confirm actual image buffer
    const imageDetails =
      await validateImageBuffer(
        file.buffer
      );


    // Generate SHA-256 hash
    const imageHash =
      generateImageHash(
        file.buffer
      );


    // Duplicate inside the
    // same submission
    if (
      submissionHashes.has(
        imageHash
      )
    ) {
      throw new Error(
        "Duplicate evidence photos were detected in this submission."
      );
    }

    submissionHashes.add(
      imageHash
    );


    // Duplicate against
    // previous reports
    const duplicateReport =
      await findReportByImageHash(
        imageHash
      );

    if (duplicateReport) {
      throw new Error(
        "Duplicate planting image detected."
      );
    }


    // Extract EXIF metadata
    const metadata = browserCapture ? {
      latitude: browserCapture.latitude,
      longitude: browserCapture.longitude,
      capturedAt: typeof browserCapture.capturedAtClient?.toDate === "function"
        ? browserCapture.capturedAtClient.toDate().toISOString()
        : new Date(Number(browserCapture.capturedAtClient?._seconds ?? browserCapture.capturedAtClient?.seconds) * 1000).toISOString(),
      gpsStatus: "browser-session",
    } : await extractImageMetadata(file.buffer);

    if (!browserCapture && isClearlyScreenshot({ fileName: file.originalname, metadata, imageDetails })) {
      throw new Error(
        "Screenshot images are not accepted as planting evidence. Please upload the original geotagged photo."
      );
    }

    const hasPhotoGpsValues = metadata.latitude !== null && metadata.latitude !== undefined &&
      metadata.longitude !== null && metadata.longitude !== undefined;
    const photoLatitude = hasPhotoGpsValues ? Number(metadata.latitude) : NaN;
    const photoLongitude = hasPhotoGpsValues ? Number(metadata.longitude) : NaN;
    const hasValidPhotoGps =
      Number.isFinite(photoLatitude) && photoLatitude >= -90 && photoLatitude <= 90 &&
      Number.isFinite(photoLongitude) && photoLongitude >= -180 && photoLongitude <= 180;

    if (!hasValidPhotoGps) {
      throw new Error(
        metadata.gpsStatus === "unparseable"
          ? "GPS metadata was found but could not be read from this photo. Please upload the original geotagged photo."
          : hasPhotoGpsValues || metadata.gpsStatus === "invalid"
            ? "This photo contains invalid GPS coordinates. Please upload an original geotagged photo with valid location information."
            : "GPS location metadata was not found in this photo. Please upload the original geotagged photo and try again."
      );
    }

    const insideBulan = isPointWithinMunicipality(photoLatitude, photoLongitude);

    if (!insideBulan) {
      throw new Error(
        "Your photo is outside the Municipality of Bulan coverage area. Please use a photo taken within Bulan and try again."
      );
    }


    // Existing automated
    // photo verification
    const verificationMetadata = metadata;

    const photoVerification =
      validatePlantingReport({
        // The shared validator handles metadata presence and capture-time checks.
        // Site verification is performed below against the saved center/radius.
        submittedLatitude: photoLatitude,
        submittedLongitude: photoLongitude,
        plantingDate:
          data.plantingDate,
        metadata: verificationMetadata,
      });

    if (photoVerification.suspiciousFlags.includes("FUTURE_IMAGE_TIMESTAMP")) {
      throw new Error("Photo capture timestamp is in the future and cannot be verified.");
    }


    // Create a new array so
    // we do not mutate a shared
    // reference unexpectedly.
    const photoFlags = [
      ...(
        photoVerification
          .suspiciousFlags ||
        []
      ),
    ];


    const photoSiteDistanceMeters = calculateDistanceMeters(
      photoLatitude,
      photoLongitude,
      siteLatitude,
      siteLongitude
    );
    const photoSiteValid = hasSavedCoverageRadius
      ? photoSiteDistanceMeters <= savedCoverageRadiusMeters
      : hasLegacySitePolygon
        ? isPointInPolygon(photoLatitude, photoLongitude, site.polygon)
        : photoSiteDistanceMeters <= SITE_GPS_TOLERANCE_METERS;

    if (browserCapture && !photoSiteValid) {
      throw new Error("Browser camera evidence must be captured within the assigned planting site.");
    }

    // Registered site check using authoritative photo EXIF coordinates.
    if (!photoSiteValid) {
      if (
        !photoFlags.includes(
          "OUTSIDE_REGISTERED_SITE"
        )
      ) {
        photoFlags.push(
          "OUTSIDE_REGISTERED_SITE"
        );
      }
    }


    const photoAutomatedStatus = automatedVerificationStatus(photoFlags);


    preparedPhotos.push({
      file,

      imageHash,

      imageDetails,

      metadata,

      latitude: photoLatitude,

      longitude: photoLongitude,

      locationSource: browserCapture ? "Browser Capture Session" : locationSource,

      evidenceSource: browserCapture ? "browser-camera" : "original-exif",

      captureSessionAuditId: browserCapture?.id || null,

      locationAccuracyMeters: browserCapture?.accuracyMeters ?? null,

      locationCapturedAt: toTimestampOrNull(metadata.capturedAt),

      photoCapturedAt: toTimestampOrNull(metadata.capturedAt),

      gpsMetadataPresent: browserCapture ? false : photoVerification.gpsMetadataPresent,

      timestampMetadataPresent: photoVerification.timestampMetadataPresent,

      // GPS validity and assigned-site matching are separate results.
      // Reaching this point means the original photo has valid EXIF GPS.
      gpsValid: true,

      // Keep the legacy distance field while also naming the site comparison explicitly.
      gpsDistanceMeters: photoSiteDistanceMeters,

      siteGpsDistanceMeters: photoSiteDistanceMeters,

      siteGpsValid: photoSiteValid,

      siteCoverageRadiusMeters: hasSavedCoverageRadius
        ? savedCoverageRadiusMeters
        : null,

      siteLocationStatus: photoSiteValid
        ? "Within Assigned Site"
        : "Outside Assigned Site",

      municipalityScope: "inside",

      siteMatch: photoSiteValid,

      locationVerificationStatus: photoSiteValid
        ? "site_match"
        : "site_mismatch",

      requiresStaffReview: !photoSiteValid,

      verifiedAt: verificationTimestamp,

      timestampValid:
        photoVerification
          .timestampValid,

      suspiciousFlags:
        photoFlags,

      automatedStatus:
        photoAutomatedStatus,
    });
  }

  return { preparedPhotos, captureEvidence, verificationTimestamp };
}

const collectSuspiciousFlags = (photos) => {
  const reportFlags =
    new Set();

  photos.forEach(
    (photo) => {
      (
        photo.suspiciousFlags ||
        []
      ).forEach(
        (flag) => {
          reportFlags.add(
            flag
          );
        }
      );
    }
  );

  const suspiciousFlags =
    Array.from(
      reportFlags
    );
  return suspiciousFlags;
};

async function uploadPreparedPhotos({ preparedPhotos, operation, recordId, evidenceType, participantId, now }, uploadedPhotos) {
  const data = { participantId };
    for (
      const preparedPhoto of
      preparedPhotos
    ) {
      const privateEvidence = operation ? await require("./evidenceWorkflow.service").workflow().upload(
        operation, uploadedPhotos.length, preparedPhoto.file, {
          recordId,
          evidenceType,
          verification: {
            capturedAt: preparedPhoto.metadata.capturedAt || null,
            latitude: preparedPhoto.latitude,
            longitude: preparedPhoto.longitude,
            gpsValid: preparedPhoto.gpsValid,
            timestampValid: preparedPhoto.timestampValid,
            siteGpsValid: preparedPhoto.siteGpsValid,
            suspiciousFlags: preparedPhoto.suspiciousFlags,
            evidenceSource: preparedPhoto.evidenceSource,
            locationSource: preparedPhoto.locationSource,
            locationAccuracyMeters: preparedPhoto.locationAccuracyMeters,
            verificationPolicyVersion: 1,
          },
        }) : null;
      const uploadedImage = privateEvidence ? { photoURL: "", filePath: "" } :
        await savePlantingPhoto({
          file:
            preparedPhoto.file,

          participantId:
            data.participantId,
        });


      const capturedAtTimestamp =
        preparedPhoto.photoCapturedAt;


      uploadedPhotos.push({
        ...(privateEvidence ? { privateEvidence, hasEvidence: true } : {}),
        photoURL:
          uploadedImage.photoURL,

        photoPath:
          uploadedImage.filePath,

        imageHash:
          preparedPhoto.imageHash,

        imageDetails: {
          width:
            preparedPhoto
              .imageDetails
              .width,

          height:
            preparedPhoto
              .imageDetails
              .height,

          format:
            preparedPhoto
              .imageDetails
              .format,
        },

        metadata: {
          latitude:
            preparedPhoto
              .metadata
              .latitude,

          longitude:
            preparedPhoto
              .metadata
              .longitude,

          capturedAt:
            capturedAtTimestamp,

          make:
            preparedPhoto
              .metadata
              .deviceMake ||
            "",

          model:
            preparedPhoto
              .metadata
              .deviceModel ||
            "",

          software:
            preparedPhoto.metadata.software || "",

          orientation:
            preparedPhoto.metadata.orientation ?? null,
        },

        uploadedAt: now,

        latitude:
          preparedPhoto.latitude,

        longitude:
          preparedPhoto.longitude,

        locationSource:
          preparedPhoto.locationSource,

        evidenceSource:
          preparedPhoto.evidenceSource,

        captureSessionAuditId:
          preparedPhoto.captureSessionAuditId,

        verificationPolicyVersion: 1,

        locationAccuracyMeters:
          preparedPhoto.locationAccuracyMeters,

        locationCapturedAt:
          preparedPhoto.locationCapturedAt,

        photoCapturedAt:
          preparedPhoto.photoCapturedAt,

        gpsMetadataPresent:
          preparedPhoto
            .gpsMetadataPresent,

        timestampMetadataPresent:
          preparedPhoto
            .timestampMetadataPresent,

        gpsDistanceMeters:
          preparedPhoto
            .gpsDistanceMeters,

        gpsValid:
          preparedPhoto
            .gpsValid,

        siteGpsDistanceMeters:
          preparedPhoto
            .siteGpsDistanceMeters,

        siteGpsValid:
          preparedPhoto
            .siteGpsValid,

        siteLocationStatus:
          preparedPhoto
            .siteLocationStatus,

        municipalityScope:
          preparedPhoto.municipalityScope,

        siteMatch:
          preparedPhoto.siteMatch,

        locationVerificationStatus:
          preparedPhoto.locationVerificationStatus,

        requiresStaffReview:
          preparedPhoto.requiresStaffReview,

        verifiedAt:
          preparedPhoto.verifiedAt,

        timestampValid:
          preparedPhoto
            .timestampValid,

        suspiciousFlags:
          preparedPhoto
            .suspiciousFlags,

        automatedStatus:
          preparedPhoto
            .automatedStatus,
      });
    }
  return uploadedPhotos;
}

const summarizeEvidencePhotos = (uploadedPhotos) => {
    const primaryPhoto =
      uploadedPhotos[0];

    const photoLatitude = Number(primaryPhoto.latitude);
    const photoLongitude = Number(primaryPhoto.longitude);
    const photoTakenAt = primaryPhoto.photoCapturedAt;
    const siteGpsDistanceMeters = Number(primaryPhoto.siteGpsDistanceMeters);


    // --------------------------------
    // REPORT-LEVEL SUMMARY
    // --------------------------------
    const allGpsMetadataPresent =
      uploadedPhotos.every(
        (photo) =>
          photo.gpsMetadataPresent
      );

    const allTimestampMetadataPresent =
      uploadedPhotos.every(
        (photo) =>
          photo
            .timestampMetadataPresent
      );

    const allGpsValid =
      uploadedPhotos.every(
        (photo) =>
          photo.gpsValid === true
      );

    const allPhotosWithinAssignedSite = uploadedPhotos.every(
      (photo) => photo.siteGpsValid === true
    );

    const siteGpsValid = allPhotosWithinAssignedSite;
    const siteLocationStatus = allPhotosWithinAssignedSite
      ? "Within Assigned Site"
      : "Outside Assigned Site";

    const allTimestampValid =
      uploadedPhotos.every(
        (photo) =>
          photo.timestampValid ===
          true
      );

    const validGpsDistances =
      uploadedPhotos
    .map((photo) =>
      photo.gpsDistanceMeters
    )
    .filter(
      (distance) =>
        distance !== null &&
        distance !== undefined &&
        Number.isFinite(
          Number(distance)
        )
    )
    .map(
      (distance) =>
        Number(distance)
    );

    const maximumPhotoGpsDistance =
      validGpsDistances.length > 0
        ? Math.max(
            ...validGpsDistances
          )
        : null;

  return { primaryPhoto, photoLatitude, photoLongitude, photoTakenAt, siteGpsDistanceMeters,
    allGpsMetadataPresent, allTimestampMetadataPresent, allGpsValid, siteGpsValid,
    siteLocationStatus, allTimestampValid, maximumPhotoGpsDistance };
};


// --------------------------------
// CREATE PLANTING REPORT
// --------------------------------
async function createPlantingReport(data, files) {
  const { idempotencyKey, ...payload } = data;
  const { runWorkflow } = require("./evidenceWorkflow.service");
  const fingerprintPayload = Object.fromEntries(["distributionId", "inventoryId", "siteId", "barangay",
    "quantityPlanted", "plantingDate", "plantingLocation", "eventId", "eventName", "remarks",
    "submittedByName", "submittedBySector", "submittedByContactNumber"].map(key => [key, payload[key]]));
  return runWorkflow({ actor: { uid: data.participantId }, workflow: "planting-report",
    key: idempotencyKey, payload: fingerprintPayload, files },
  operation => createPlantingReportImpl({ ...payload, workflowOperation: operation }, files),
  link => getPlantingReportById(link.recordId));
}
const createPlantingReportImpl = async (
  data,
  files
) => {
  // --------------------------------
  // 1. VALIDATE PHOTO COUNT
  // --------------------------------
  const evidenceFiles =
    Array.isArray(files)
      ? files
      : [];

  if (
    evidenceFiles.length === 0
  ) {
    throw new Error(
      "At least one planting evidence photo is required."
    );
  }

  if (
    evidenceFiles.length >
    MAX_EVIDENCE_PHOTOS
  ) {
    throw new Error(
      "A maximum of 10 planting evidence photos is allowed."
    );
  }


  // Steps 2-11: distribution, date, quantity, site and event validation.
  const {
    distribution, selectedDistributionItem, quantityPlanted, quantityReleased, requestedQuantity,
    site, siteLatitude, siteLongitude, savedCoverageRadiusMeters, hasSavedCoverageRadius,
    hasLegacySitePolygon, linkedEvent, submittedEventId, isOriginalRequester,
  } = await resolveSubmissionContext(data);

  // Never trust client/device coordinates as planting-photo evidence.
  const locationSource = PHOTO_EXIF_LOCATION_SOURCE;

  // --------------------------------
  // 12. VALIDATE ALL PHOTOS
  // BEFORE SAVING ANYTHING
  // --------------------------------
  const { preparedPhotos, captureEvidence, verificationTimestamp } =
    await prepareEvidencePhotos(data, evidenceFiles, {
      site, siteLatitude, siteLongitude, savedCoverageRadiusMeters, hasSavedCoverageRadius,
      hasLegacySitePolygon, submittedEventId,
    });


  // --------------------------------
  // 13. BUILD REPORT-LEVEL
  // VERIFICATION RESULT
  // --------------------------------
  const suspiciousFlags = collectSuspiciousFlags(preparedPhotos);

  const automatedStatus = automatedVerificationStatus(suspiciousFlags);
  const submissionVerificationStatus = automatedStatus === "Passed Automated Check"
    ? "Verified" : "Needs Review";
  const submissionStaffReviewStatus = "Pending Review";


  // --------------------------------
  // 14. SAVE ALL PHOTOS
  // --------------------------------
  const uploadedPhotos = [];
  const operation = data.workflowOperation;
  let persisted = false;
  const now = verificationTimestamp;

  try {
    await uploadPreparedPhotos({
      preparedPhotos, operation, recordId: operation?.targetId,
      evidenceType: linkedEvent?.sourceRequestId ? "planting-contribution" : "planting-report",
      participantId: data.participantId, now,
    }, uploadedPhotos);


    // --------------------------------
    // 15. BACKWARD-COMPATIBLE
    // PRIMARY PHOTO
    //
    // Existing frontend can still
    // read photoURL/photoPath/etc.
    // until PlantingPage.jsx is
    // updated to use photos[].
    // --------------------------------
    const { primaryPhoto, photoLatitude, photoLongitude, photoTakenAt, siteGpsDistanceMeters,
      allGpsMetadataPresent, allTimestampMetadataPresent, allGpsValid, siteGpsValid,
      siteLocationStatus, allTimestampValid, maximumPhotoGpsDistance } =
      summarizeEvidencePhotos(uploadedPhotos);


    // --------------------------------
    // 16. CREATE REPORT DATA
    // --------------------------------
    const reportData = {
      distributionId:
        data.distributionId,

      requestId:
        distribution.requestId ||
        "",

      requestNumber:
        distribution.requestNumber ||
        "",

      inventoryId:
        selectedDistributionItem?.inventoryId ||
        distribution.inventoryId ||
        "",

      participantId:
        data.participantId,

      authenticatedSubmitterUid:
        data.participantId,

      submittedByName:
        data.submittedByName,

      submittedBySector:
        data.submittedBySector,

      submittedByContactNumber:
        data.submittedByContactNumber,

      participantName:
        data.participantName ||
        distribution.participantName ||
        "",

      participantType:
        data.participantType ||
        "",

      participantContactNumber:
        data.participantContactNumber ||
        "",

      participantBarangay:
        data.participantBarangay ||
        "",

      organizationAffiliation:
        data
          .organizationAffiliation ||
        "",

      organization:
        distribution.organization ||
        "",

      species:
        selectedDistributionItem?.species ||
        distribution.species ||
        "",

      requestedQuantity,

      quantityReleased,

      quantityPlanted,

      plantingDate:
        data.plantingDate,


      // --------------------------------
      // REGISTERED PLANTING SITE
      // --------------------------------
      siteId:
        data.siteId,

      siteName:
        site.siteName || "",

      barangay:
        site.barangay || "",

      municipality:
        site.municipality || "",

      province:
        site.province || "",

      plantingLocation:
        data.plantingLocation ||
        site.siteName ||
        "",


      
      // EVENT REFERENCE
  
          eventId:
      linkedEvent
        ? linkedEvent.eventId ||
          linkedEvent.id ||
          submittedEventId
        : "",

    eventName:
      linkedEvent
        ? linkedEvent.name || ""
        : "",


      // --------------------------------
      // AUTHORITATIVE GPS EXTRACTED FROM PRIMARY PHOTO EXIF
      // --------------------------------
      latitude:
        photoLatitude,

      longitude:
        photoLongitude,

      gpsAccuracyMeters: primaryPhoto.locationAccuracyMeters,

      locationSource: primaryPhoto.locationSource,

      evidenceSource: primaryPhoto.evidenceSource,

      locationCapturedAt:
        primaryPhoto.locationCapturedAt,

      photoTakenAt,


      // --------------------------------
      // REGISTERED SITE GPS
      // --------------------------------
      siteLatitude,

      siteLongitude,

      siteGpsDistanceMeters,

      siteGpsValid,

      siteLocationStatus,

      municipalityScope: "inside",

      siteMatch: siteGpsValid,

      locationVerificationStatus: siteGpsValid
        ? "site_match"
        : "site_mismatch",

      requiresStaffReview: !siteGpsValid,

      verifiedAt: now,

      siteGpsToleranceMeters:
        hasSavedCoverageRadius
          ? savedCoverageRadiusMeters
          : SITE_GPS_TOLERANCE_METERS,

      siteCoverageRadiusMeters: hasSavedCoverageRadius
        ? savedCoverageRadiusMeters
        : null,


      remarks:
        data.remarks?.trim() ||
        "",


      // --------------------------------
      // NEW MULTIPLE-PHOTO STRUCTURE
      // --------------------------------
      photoCount:
        uploadedPhotos.length,

      photos:
        uploadedPhotos,

      imageHashes:
        uploadedPhotos.map(
          (photo) =>
            photo.imageHash
        ),


      // --------------------------------
      // TEMPORARY LEGACY PRIMARY
      // PHOTO FIELDS
      //
      // Keep these so the existing
      // frontend does not break.
      // --------------------------------
      photoURL:
        primaryPhoto.photoURL,

      photoPath:
        primaryPhoto.photoPath,

      imageHash:
        primaryPhoto.imageHash,

      imageDetails:
        primaryPhoto.imageDetails,

      metadata:
        primaryPhoto.metadata,


      duplicateDetected:
        false,


      // --------------------------------
      // REPORT-LEVEL PHOTO
      // VERIFICATION SUMMARY
      // --------------------------------
      gpsMetadataPresent:
        allGpsMetadataPresent,

      timestampMetadataPresent:
        allTimestampMetadataPresent,

      gpsDistanceMeters:
        maximumPhotoGpsDistance,

      gpsValid:
        allGpsValid,

      timestampValid:
        allTimestampValid,

      suspiciousFlags,


      // Keep the original automated result after Staff makes a final decision.
      automatedVerificationStatus:
        automatedStatus,

      verificationStatus:
        "Pending Review",
      technicalVerificationStatus:
        submissionVerificationStatus,
      staffReviewStatus: submissionStaffReviewStatus,
      staffApprovalRequired: true,
      requiresStaffReview: true,
      submissionWorkflowVersion: 2,


      reviewedBy: "",
      reviewedByName: "",
      reviewRemarks: "",
      reviewedAt: null,

      approvedBy: "",
      approvalRemarks: "",
      approvedAt: null,

      rejectedBy: "",
      rejectionRemarks: "",
      rejectedAt: null,

      createdAt:
        now,

      updatedAt:
        now,
    };
    if (activationState().enabled) reportData.earlyMonitoringOriginalSubmittedAt = now;


    // --------------------------------
    // 17. SAVE TO FIRESTORE
    // --------------------------------
    if (linkedEvent?.sourceRequestId) {
      const allocatedItems = linkedEvent.seedlingItems || [];
      const inventoryId = selectedDistributionItem?.inventoryId || data.inventoryId ||
        (allocatedItems.length === 1 ? allocatedItems[0].inventoryId : "");
      if (!inventoryId) throw new Error("Select a released seedling tree item for this submission.");
      const allocation = allocatedItems.find((item) => item.inventoryId === inventoryId);
      if (!allocation || !linkedEvent.allocationReleasedAt) {
        throw new Error("Seedling tree item has not been released for this event.");
      }
      const contributionRef = operation ? contributionCollection.doc(operation.targetId) : contributionCollection.doc();
      let parentId;
      await db.runTransaction(async (transaction) => {
        const complete = operation ? await require("./evidenceWorkflow.service").workflow().prepareLink(transaction, operation) : null;
        const consumeCaptures = await require("./evidenceCaptureSession.service").prepareConsumption(transaction, captureEvidence);
        const staffRecipients = await getRoleRecipientsInTransaction(transaction, ["staff"]);
        const eventRef = db.collection(EVENT_COLLECTION).doc(submittedEventId);
        const eventDoc = await transaction.get(eventRef);
        if (!eventDoc.exists) throw new Error("Selected planting event was not found.");
        const event = eventDoc.data();
        assertReportableEvent(event);
        if (String(event.plantingSiteId || "") !== String(data.siteId) ||
            normalizeBarangay(event.barangay) !== normalizeBarangay(site.barangay)) {
          throw new Error("The selected planting event does not match the selected site and barangay.");
        }
        const currentAllocation = (event.seedlingItems || []).find((item) => item.inventoryId === inventoryId);
        if (!event.allocationReleasedAt || !currentAllocation) {
          throw new Error("Seedling tree item has not been released for this event.");
        }
        const current = Number(event.recordedSeedlingsByInventory?.[inventoryId] || 0);
        const reserved = Number(event.pendingSeedlingsByInventory?.[inventoryId] || 0);
        const remaining = Math.max(0, Number(currentAllocation.quantity) - current - reserved);
        if (quantityPlanted > remaining) {
          throw new Error(`Quantity exceeds the remaining reportable quantity. Only ${remaining} trees remain available for reporting.`);
        }
        parentId = `event_${submittedEventId}`;
        const hashDocs = await Promise.all(uploadedPhotos.map((photo) =>
          transaction.get(evidenceHashCollection.doc(photo.imageHash))));
        if (hashDocs.some((doc) => doc.exists)) {
          throw new Error("Duplicate planting image detected.");
        }
        const initialProgress = quantityPlanted >= Number(event.seedlingTotalQuantity || 0) &&
          submissionStaffReviewStatus === "Pending Review"
          ? "Fully Reported — Awaiting Review"
          : quantityPlanted >= Number(event.seedlingTotalQuantity || 0)
            ? "Completed" : "Partial";
        const parent = await parentForEventInTransaction(
          transaction, submittedEventId, event, now, quantityPlanted, initialProgress, {
            activeSubmittedQuantity: quantityPlanted,
            acceptedQuantity: 0,
            pendingReviewQuantity: quantityPlanted,
            reportingProgress: initialProgress,
          }
        );
        if (complete) complete({ collection: "plantingReports", recordId: parentId, contributionId: contributionRef.id });
        consumeCaptures(`${parentId}:${contributionRef.id}`);
        if (!parent.created && !["Draft", "Pending", "Pending Review", "Awaiting Submission", "Partial",
          "Fully Reported — Awaiting Review", "Fully Reported â€” Awaiting Review"].includes(parent.data.verificationStatus)) {
          throw new Error("This planting report has already been finalized.");
        }
        const recorded = { ...(event.recordedSeedlingsByInventory || {}) };
        recorded[inventoryId] = current + quantityPlanted;
        transaction.update(eventRef, {
          recordedSeedlingsByInventory: recorded,
          recordedSeedlingQuantity: Number(event.recordedSeedlingQuantity || 0) + quantityPlanted,
          remainingSeedlingQuantity: Number(event.seedlingTotalQuantity || 0) -
            Number(event.recordedSeedlingQuantity || 0) - quantityPlanted,
          updatedAt: now,
        });
        if (!parent.created) {
          const nextActive = Number(parent.data.activeSubmittedQuantity ?? parent.data.quantityPlanted ?? 0) + quantityPlanted;
          const nextAccepted = Number(parent.data.acceptedQuantity || 0);
          const nextPending = Number(parent.data.pendingReviewQuantity || 0) + quantityPlanted;
          const totalReleased = Number(event.seedlingTotalQuantity || parent.data.quantityReleased || 0);
          const nextProgress = nextActive >= totalReleased && nextPending > 0
            ? "Fully Reported — Awaiting Review"
            : nextAccepted >= totalReleased && nextPending === 0
              ? "Completed"
              : nextActive > 0 ? "Partial" : "Awaiting Submission";
          transaction.update(parent.ref, {
            quantityPlanted: Number(parent.data.quantityPlanted || 0) + quantityPlanted,
            activeSubmittedQuantity: nextActive,
            acceptedQuantity: nextAccepted,
            pendingReviewQuantity: nextPending,
            remainingAvailableQuantity: Math.max(0, totalReleased - nextActive),
            reportingProgress: nextProgress,
            verificationStatus: nextProgress,
            submittedAt: now,
            updatedAt: now,
            ...(!parent.data.earlyMonitoringOriginalSubmittedAt && activationState().enabled
              ? { earlyMonitoringOriginalSubmittedAt: now } : {}),
          });
        }
        transaction.create(contributionRef, {
          reportId: parentId,
          requestId: event.sourceRequestId,
          eventId: submittedEventId,
          participantId: data.participantId,
          contributorId: data.participantId,
          contributorName: data.participantName || distribution.participantName || "",
          authenticatedSubmitterUid: data.participantId,
          submittedByName: data.submittedByName,
          submittedBySector: data.submittedBySector,
          submittedByContactNumber: data.submittedByContactNumber,
          participantType: isOriginalRequester ? "requester" : "participant",
          participantUserType: data.participantType || "",
          participantBarangay: data.participantBarangay || "",
          organizationAffiliation: data.organizationAffiliation || "",
          participantContactNumber: data.participantContactNumber || "",
          inventoryId,
          species: currentAllocation.species,
          requestedQuantity,
          releasedQuantity: quantityReleased,
          quantity: quantityPlanted,
          recordedAt: now,
          photos: uploadedPhotos,
          imageHashes: uploadedPhotos.map((photo) => photo.imageHash),
          automatedVerificationStatus: automatedStatus,
          verificationStatus: submissionVerificationStatus,
          staffReviewStatus: submissionStaffReviewStatus,
          staffApprovalRequired: true,
          submissionWorkflowVersion: 2,
          verificationDetails: suspiciousFlags,
          reviewedBy: "",
          reviewedByName: "",
          reviewedAt: null,
          rejectionReason: "",
          suspiciousFlags,
          plantingDate: data.plantingDate,
          latitude: photoLatitude,
          longitude: photoLongitude,
          locationSource,
          gpsAccuracyMeters: primaryPhoto.locationAccuracyMeters,
          locationCapturedAt: primaryPhoto.locationCapturedAt,
          photoCapturedAt: primaryPhoto.photoCapturedAt,
          gpsMetadataPresent: allGpsMetadataPresent,
          gpsValid: allGpsValid,
          siteGpsDistanceMeters,
          siteCoverageRadiusMeters: hasSavedCoverageRadius
            ? savedCoverageRadiusMeters
            : null,
          siteGpsToleranceMeters: hasSavedCoverageRadius
            ? savedCoverageRadiusMeters
            : SITE_GPS_TOLERANCE_METERS,
          siteGpsValid,
          siteLocationStatus,
          municipalityScope: "inside",
          siteMatch: siteGpsValid,
          locationVerificationStatus: siteGpsValid ? "site_match" : "site_mismatch",
          requiresStaffReview: true,
          verifiedAt: now,
        });
        for (const photo of uploadedPhotos) {
          transaction.create(evidenceHashCollection.doc(photo.imageHash), {
            reportId: parentId,
            contributionId: contributionRef.id,
            eventId: submittedEventId,
            createdAt: now,
          });
        }
        const submitterName = data.submittedByName || data.participantName ||
          distribution.participantName || "a participant";
        staffRecipients.forEach((recipient) => createNotificationInTransaction(transaction, {
          notificationId: `planting_report_submitted_staff_${parentId}_${contributionRef.id}_${recipient.id}`,
          recipientUserId: recipient.id,
          type: "planting_report_submitted_staff",
          title: "New Planting Report Submitted",
          message: `${submitterName} submitted planting evidence for ${linkedEvent?.name || site.siteName || parentId}.`,
          relatedRecordType: "plantingReport",
          relatedRecordId: parentId,
          relatedSubrecordId: contributionRef.id,
          createdAt: now,
          details: { submitterName, eventName: linkedEvent?.name || "", siteName: site.siteName || "", submittedAt: now },
        }));
        createNotificationInTransaction(transaction, {
          notificationId: `planting_report_submitted_${parentId}_${contributionRef.id}_${data.participantId}`,
          recipientUserId: data.participantId,
          type: "planting_report_submitted",
          title: "Planting Report Submitted",
          message: "Your planting report was submitted and is pending MENRO Staff verification.",
          relatedRecordType: "plantingReport",
          relatedRecordId: parentId,
          relatedSubrecordId: contributionRef.id,
          createdAt: now,
        });
        if (suspiciousFlags.length > 0 || automatedStatus === "Flagged") {
          staffRecipients.forEach((recipient) => createNotificationInTransaction(transaction, {
            notificationId: `planting_evidence_flagged_${parentId}_${contributionRef.id}_${recipient.id}`,
            recipientUserId: recipient.id,
            type: "planting_evidence_flagged",
            title: "Planting Evidence Requires Review",
            message: `Evidence submitted by ${submitterName} has verification findings requiring Staff review.`,
            relatedRecordType: "plantingReport",
            relatedRecordId: parentId,
            relatedSubrecordId: contributionRef.id,
            createdAt: now,
            details: { suspiciousFlags },
          }));
        }
      });
      persisted = true;
      const doc = await reportCollection.doc(parentId).get();
      return reportDetails(doc.id, doc.data());
    }

    const docRef = operation ? reportCollection.doc(operation.targetId) : reportCollection.doc();
    const hashRefs = uploadedPhotos.map((photo) => evidenceHashCollection.doc(photo.imageHash));
    let reportNumber = "";
    await db.runTransaction(async (transaction) => {
      const complete = operation ? await require("./evidenceWorkflow.service").workflow().prepareLink(transaction, operation) : null;
      const consumeCaptures = await require("./evidenceCaptureSession.service").prepareConsumption(transaction, captureEvidence);
      const staffRecipients = await getRoleRecipientsInTransaction(transaction, ["staff"]);
      const hashDocs = await Promise.all(hashRefs.map((hashRef) => transaction.get(hashRef)));
      if (hashDocs.some((hashDoc) => hashDoc.exists)) {
        throw new Error("Duplicate planting image detected.");
      }
      reportNumber = await nextRecordNumber(transaction, {
        prefix: "RPT",
        counterKey: "plantingReports",
        date: typeof now?.toDate === "function" ? now.toDate() : new Date(),
        timestamp: now,
      });
      if (complete) complete({ collection: "plantingReports", recordId: docRef.id });
      consumeCaptures(docRef.id);
      transaction.create(docRef, { ...reportData, reportNumber });
      hashRefs.forEach((hashRef) => transaction.create(hashRef, {
        reportId: docRef.id,
        createdAt: now,
      }));
      const submitterName = data.submittedByName || data.participantName ||
        distribution.participantName || "a participant";
      staffRecipients.forEach((recipient) => createNotificationInTransaction(transaction, {
        notificationId: `planting_report_submitted_staff_${docRef.id}_${recipient.id}`,
        recipientUserId: recipient.id,
        type: "planting_report_submitted_staff",
        title: "New Planting Report Submitted",
        message: `${submitterName} submitted planting evidence for ${site.siteName || docRef.id}.`,
        relatedRecordType: "plantingReport",
        relatedRecordId: docRef.id,
        createdAt: now,
        details: { reportNumber, submitterName, eventName: linkedEvent?.name || "", siteName: site.siteName || "", submittedAt: now },
      }));
      createNotificationInTransaction(transaction, {
        notificationId: `planting_report_submitted_${docRef.id}_${data.participantId}`,
        recipientUserId: data.participantId,
        type: "planting_report_submitted",
        title: "Planting Report Submitted",
        message: `${reportNumber} was submitted and is pending MENRO Staff verification.`,
        relatedRecordType: "plantingReport",
        relatedRecordId: docRef.id,
        createdAt: now,
      });
      if (suspiciousFlags.length > 0 || automatedStatus === "Flagged") {
        staffRecipients.forEach((recipient) => createNotificationInTransaction(transaction, {
          notificationId: `planting_evidence_flagged_${docRef.id}_${recipient.id}`,
          recipientUserId: recipient.id,
          type: "planting_evidence_flagged",
          title: "Planting Evidence Requires Review",
          message: `Evidence for ${reportNumber} has verification findings requiring Staff review.`,
          relatedRecordType: "plantingReport",
          relatedRecordId: docRef.id,
          createdAt: now,
          details: { reportNumber, suspiciousFlags },
        }));
      }
    });
    persisted = true;
    return { id: docRef.id, ...reportData, reportNumber };
  } catch (error) {
    if (persisted) throw error;
    // --------------------------------
    // REMOVE ALL PHOTOS ALREADY
    // SAVED IF ANY LATER STEP FAILS
    // --------------------------------
    for (
      const uploadedPhoto of
      uploadedPhotos
    ) {
      if (
        !uploadedPhoto
          ?.photoPath
      ) {
        continue;
      }

      try {
        await deletePlantingPhoto(
          uploadedPhoto.photoPath
        );
      } catch (
        cleanupError
      ) {
        console.error(
          "Failed to clean up uploaded planting photo:",
          cleanupError
        );
      }
    }

    throw error;
  }
};


// --------------------------------
// REQUESTER CORRECTION
//
// A submission Staff rejected is "returned for correction". Its owner may
// edit and resubmit the SAME plantingContributions document: history is
// appended, evidence is kept unless removed, and new photos pass exactly
// the same validation pipeline as create.
// --------------------------------
const SUBMISSION_NOT_FOUND = "Planting report submission not found.";
const RESUBMIT_NOT_OWNER = "You can only correct your own planting report submissions.";
const RESUBMIT_NOT_RETURNED = "Only planting report submissions returned for correction can be resubmitted.";
const RESUBMIT_REFERENCE_CHANGED = "Seedling request references cannot be changed when resubmitting a planting report.";
const RESUBMIT_KEPT_PHOTOS_INVALID = "Kept evidence photos do not match this submission.";

const assertResubmittable = (doc, participantId) => {
  if (!doc.exists) throw new Error(SUBMISSION_NOT_FOUND);
  const current = doc.data();
  if ((current.contributorId || current.participantId) !== participantId) {
    throw new Error(RESUBMIT_NOT_OWNER);
  }
  if (normalizeSubmission(current).staffReviewStatus !== "Rejected") {
    throw new Error(RESUBMIT_NOT_RETURNED);
  }
  return current;
};

// keptPhotoHashes omitted => keep every existing photo. Otherwise it must be a
// JSON array of this submission's own imageHash values. Original order is kept.
const selectKeptPhotos = (value, currentPhotos) => {
  if (value === undefined || value === null) return currentPhotos.slice();
  let hashes;
  try {
    hashes = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    throw new Error(RESUBMIT_KEPT_PHOTOS_INVALID);
  }
  const currentHashes = new Set(currentPhotos.map((photo) => photo.imageHash).filter(Boolean));
  if (!Array.isArray(hashes) || new Set(hashes).size !== hashes.length ||
      hashes.some((hash) => typeof hash !== "string" || !currentHashes.has(hash))) {
    throw new Error(RESUBMIT_KEPT_PHOTOS_INVALID);
  }
  const keep = new Set(hashes);
  return currentPhotos.filter((photo) => keep.has(photo.imageHash));
};

async function resubmitPlantingReport(id, participantId, data, files) {
  const { idempotencyKey, ...payload } = data;
  const { runWorkflow } = require("./evidenceWorkflow.service");
  const fingerprintPayload = Object.fromEntries(["quantityPlanted", "plantingDate", "siteId", "barangay",
    "plantingLocation", "eventId", "eventName", "remarks", "keptPhotoHashes"].map((key) => [key, payload[key]]));
  return runWorkflow({ actor: { uid: participantId }, workflow: "planting-report", target: String(id || ""),
    key: idempotencyKey, payload: fingerprintPayload, files },
  (operation) => resubmitPlantingReportImpl(id, participantId, { ...payload, workflowOperation: operation }, files),
  (link) => getPlantingReportById(link.recordId));
}

const resubmitPlantingReportImpl = async (id, participantId, data, files) => {
  if (typeof id !== "string" || !id.trim() || id.includes("/")) throw new Error(SUBMISSION_NOT_FOUND);
  const newFiles = Array.isArray(files) ? files : [];
  const contributionRef = contributionCollection.doc(id);
  const current = assertResubmittable(await contributionRef.get(), participantId);

  const keptPhotos = selectKeptPhotos(data.keptPhotoHashes,
    Array.isArray(current.photos) ? current.photos : []);
  const totalPhotos = keptPhotos.length + newFiles.length;
  if (totalPhotos === 0) throw new Error("At least one planting evidence photo is required.");
  if (totalPhotos > MAX_EVIDENCE_PHOTOS) throw new Error("A maximum of 10 planting evidence photos is allowed.");

  // Seedling request references are fixed to the original submission.
  const parentSnapshot = await reportRefFor(current.reportId).get();
  if (!parentSnapshot.exists) throw new Error("Planting report not found.");
  const parentRecord = parentSnapshot.data();
  const fixedReferences = {
    distributionId: current.distributionId || parentRecord.distributionId || current.requestId || "",
    inventoryId: current.inventoryId || "",
    species: current.species || "",
  };
  for (const [key, value] of Object.entries(fixedReferences)) {
    const submitted = String(data[key] ?? "").trim();
    if (submitted && submitted !== String(value)) throw new Error(RESUBMIT_REFERENCE_CHANGED);
  }
  const submittedEventId = String(data.eventId || current.eventId || "").trim();
  if (submittedEventId !== String(current.eventId || "")) {
    throw new Error("Selected event does not match the released distribution.");
  }

  const submission = {
    ...data,
    participantId,
    distributionId: fixedReferences.distributionId,
    inventoryId: fixedReferences.inventoryId,
    eventId: submittedEventId,
  };
  // Same distribution / date / quantity / site / event validation as create.
  const context = await resolveSubmissionContext(submission);
  const { quantityPlanted, site, linkedEvent, savedCoverageRadiusMeters, hasSavedCoverageRadius } = context;
  if (!linkedEvent?.sourceRequestId) {
    throw new Error("Selected event does not match the released distribution.");
  }

  // Same GPS / municipality / site / duplicate validation as create, for NEW photos only.
  // Kept photos keep their original stored objects untouched.
  const { preparedPhotos, captureEvidence, verificationTimestamp } =
    await prepareEvidencePhotos(submission, newFiles, context);

  const uploadedPhotos = [];
  const operation = data.workflowOperation;
  const now = verificationTimestamp;
  let persisted = false;
  let parentId = current.reportId;

  try {
    await uploadPreparedPhotos({
      preparedPhotos, operation, recordId: id, evidenceType: "planting-contribution",
      participantId, now,
    }, uploadedPhotos);

    const photos = [...keptPhotos, ...uploadedPhotos];
    const summary = summarizeEvidencePhotos(photos);
    const suspiciousFlags = collectSuspiciousFlags(photos);
    const automatedStatus = automatedVerificationStatus(suspiciousFlags);
    const submissionVerificationStatus = automatedStatus === "Passed Automated Check"
      ? "Verified" : "Needs Review";

    await db.runTransaction(async (transaction) => {
      const complete = operation ? await require("./evidenceWorkflow.service").workflow().prepareLink(transaction, operation) : null;
      const consumeCaptures = await require("./evidenceCaptureSession.service").prepareConsumption(transaction, captureEvidence);
      const staffRecipients = await getRoleRecipientsInTransaction(transaction, ["staff"]);
      const latest = assertResubmittable(await transaction.get(contributionRef), participantId);
      const latestHashes = new Set((latest.photos || []).map((photo) => photo.imageHash));
      if (keptPhotos.some((photo) => !latestHashes.has(photo.imageHash))) {
        throw new Error(RESUBMIT_KEPT_PHOTOS_INVALID);
      }
      parentId = latest.reportId;
      const parentRef = reportRefFor(parentId);
      const eventRef = db.collection(EVENT_COLLECTION).doc(latest.eventId);
      const [eventDoc, parentDoc, ...hashDocs] = await Promise.all([
        transaction.get(eventRef),
        transaction.get(parentRef),
        ...uploadedPhotos.map((photo) => transaction.get(evidenceHashCollection.doc(photo.imageHash))),
      ]);
      if (!eventDoc.exists) throw new Error("Selected planting event was not found.");
      if (!parentDoc.exists) throw new Error("Planting report not found.");
      const event = eventDoc.data();
      const parent = parentDoc.data();
      assertReportableEvent(event);
      if (String(event.plantingSiteId || "") !== String(submission.siteId) ||
          normalizeBarangay(event.barangay) !== normalizeBarangay(site.barangay)) {
        throw new Error("The selected planting event does not match the selected site and barangay.");
      }
      const inventoryId = latest.inventoryId;
      const currentAllocation = (event.seedlingItems || []).find((item) => item.inventoryId === inventoryId);
      if (!event.allocationReleasedAt || !currentAllocation) {
        throw new Error("Seedling tree item has not been released for this event.");
      }
      if (hashDocs.some((doc) => doc.exists)) {
        throw new Error("Duplicate planting image detected.");
      }
      if (!["Draft", "Pending", "Pending Review", "Awaiting Submission", "Partial",
        "Fully Reported — Awaiting Review", "Fully Reported â€” Awaiting Review"].includes(parent.verificationStatus)) {
        throw new Error("This planting report has already been finalized.");
      }

      // rejectReport already released this submission's quantity, so the
      // remaining amounts below include it.
      const recordedForItem = Number(event.recordedSeedlingsByInventory?.[inventoryId] || 0);
      const reserved = Number(event.pendingSeedlingsByInventory?.[inventoryId] || 0);
      const itemRemaining = Math.max(0, Number(currentAllocation.quantity) - recordedForItem - reserved);
      const totalReleased = Number(event.seedlingTotalQuantity || parent.quantityReleased || 0);
      const previousActive = Number(parent.activeSubmittedQuantity ?? parent.quantityPlanted ?? 0);
      const remaining = Math.min(itemRemaining, Math.max(0, totalReleased - previousActive));
      if (quantityPlanted > remaining) {
        throw new Error(`Quantity exceeds the remaining reportable quantity. Only ${remaining} trees remain available for reporting.`);
      }

      if (complete) complete({ collection: "plantingReports", recordId: parentId, contributionId: id });
      consumeCaptures(`${parentId}:${id}`);

      // Re-apply counters exactly as a fresh submission does (inverse of rejectReport).
      const recorded = { ...(event.recordedSeedlingsByInventory || {}) };
      recorded[inventoryId] = recordedForItem + quantityPlanted;
      transaction.update(eventRef, {
        recordedSeedlingsByInventory: recorded,
        recordedSeedlingQuantity: Number(event.recordedSeedlingQuantity || 0) + quantityPlanted,
        remainingSeedlingQuantity: Number(event.seedlingTotalQuantity || 0) -
          Number(event.recordedSeedlingQuantity || 0) - quantityPlanted,
        updatedAt: now,
      });
      const nextActive = previousActive + quantityPlanted;
      const nextAccepted = Number(parent.acceptedQuantity || 0);
      const nextPending = Number(parent.pendingReviewQuantity || 0) + quantityPlanted;
      const nextProgress = nextActive >= totalReleased && nextPending > 0
        ? "Fully Reported — Awaiting Review"
        : nextAccepted >= totalReleased && nextPending === 0
          ? "Completed"
          : nextActive > 0 ? "Partial" : "Awaiting Submission";
      transaction.update(parentRef, {
        quantityPlanted: Number(parent.quantityPlanted || 0) + quantityPlanted,
        activeSubmittedQuantity: nextActive,
        acceptedQuantity: nextAccepted,
        pendingReviewQuantity: nextPending,
        rejectedQuantity: Math.max(0, Number(parent.rejectedQuantity || 0) - Number(latest.quantity || 0)),
        remainingAvailableQuantity: Math.max(0, totalReleased - nextActive),
        reportingProgress: nextProgress,
        verificationStatus: nextProgress,
        submittedAt: now,
        updatedAt: now,
        ...(!parent.earlyMonitoringOriginalSubmittedAt && activationState().enabled
          ? { earlyMonitoringOriginalSubmittedAt: now } : {}),
      });

      const historyEntry = {
        rejectionReason: latest.rejectionReason || "",
        ...(latest.rejectionRemarks ? { rejectionRemarks: latest.rejectionRemarks } : {}),
        ...(latest.reviewRemarks ? { reviewRemarks: latest.reviewRemarks } : {}),
        rejectedAt: latest.rejectedAt ?? latest.reviewedAt ?? null,
        reviewedBy: latest.reviewedBy || "",
        reviewedByName: latest.reviewedByName || "",
        resubmittedAt: now,
        previousQuantity: Number(latest.quantity || 0),
        previousPlantingDate: latest.plantingDate || "",
        previousImageHashes: (latest.photos || []).map((photo) => photo.imageHash).filter(Boolean),
      };
      const resubmissionCount = Number(latest.resubmissionCount || 0) + 1;
      transaction.update(contributionRef, {
        quantity: quantityPlanted,
        plantingDate: submission.plantingDate,
        remarks: String(submission.remarks || "").trim(),
        photos,
        imageHashes: photos.map((photo) => photo.imageHash),
        automatedVerificationStatus: automatedStatus,
        verificationStatus: submissionVerificationStatus,
        staffReviewStatus: "Pending Review",
        staffApprovalRequired: true,
        verificationDetails: suspiciousFlags,
        suspiciousFlags,
        // Clear the current rejection so it no longer reads as returned.
        reviewedBy: "",
        reviewedByName: "",
        reviewedAt: null,
        rejectionReason: "",
        rejectedAt: null,
        ...("rejectionRemarks" in latest ? { rejectionRemarks: "" } : {}),
        ...("reviewRemarks" in latest ? { reviewRemarks: "" } : {}),
        latitude: summary.photoLatitude,
        longitude: summary.photoLongitude,
        locationSource: PHOTO_EXIF_LOCATION_SOURCE,
        gpsAccuracyMeters: summary.primaryPhoto.locationAccuracyMeters ?? null,
        locationCapturedAt: summary.primaryPhoto.locationCapturedAt ?? null,
        photoCapturedAt: summary.primaryPhoto.photoCapturedAt ?? null,
        gpsMetadataPresent: summary.allGpsMetadataPresent,
        gpsValid: summary.allGpsValid,
        siteGpsDistanceMeters: summary.siteGpsDistanceMeters,
        siteCoverageRadiusMeters: hasSavedCoverageRadius ? savedCoverageRadiusMeters : null,
        siteGpsToleranceMeters: hasSavedCoverageRadius ? savedCoverageRadiusMeters : SITE_GPS_TOLERANCE_METERS,
        siteGpsValid: summary.siteGpsValid,
        siteLocationStatus: summary.siteLocationStatus,
        municipalityScope: "inside",
        siteMatch: summary.siteGpsValid,
        locationVerificationStatus: summary.siteGpsValid ? "site_match" : "site_mismatch",
        requiresStaffReview: true,
        verifiedAt: now,
        correctionHistory: [...(Array.isArray(latest.correctionHistory) ? latest.correctionHistory : []), historyEntry],
        resubmittedAt: now,
        resubmissionCount,
        updatedAt: now,
      });
      for (const photo of uploadedPhotos) {
        transaction.create(evidenceHashCollection.doc(photo.imageHash), {
          reportId: parentId,
          contributionId: id,
          eventId: latest.eventId,
          createdAt: now,
        });
      }
      createVerificationLogInTransaction(transaction, {
        plantingReportId: parentId, submissionId: id, action: "Participant Resubmission",
        previousStatus: "Rejected", newStatus: "Pending Review",
        performedBy: participantId, performedByRole: "participant",
        remarks: String(submission.remarks || "").trim(), createdAt: now,
      });
      const submitterName = latest.submittedByName || latest.contributorName || "a participant";
      staffRecipients.forEach((recipient) => createNotificationInTransaction(transaction, {
        notificationId: `planting_report_resubmitted_staff_${parentId}_${id}_${resubmissionCount}_${recipient.id}`,
        recipientUserId: recipient.id,
        type: "planting_report_submitted_staff",
        title: "Planting Report Resubmitted",
        message: `${submitterName} resubmitted corrected planting evidence for ${linkedEvent?.name || site.siteName || parentId}.`,
        relatedRecordType: "plantingReport",
        relatedRecordId: parentId,
        relatedSubrecordId: id,
        createdAt: now,
        details: { submitterName, eventName: linkedEvent?.name || "", siteName: site.siteName || "", submittedAt: now, resubmissionCount },
      }));
      createNotificationInTransaction(transaction, {
        notificationId: `planting_report_resubmitted_${parentId}_${id}_${resubmissionCount}_${participantId}`,
        recipientUserId: participantId,
        type: "planting_report_submitted",
        title: "Planting Report Resubmitted",
        message: "Your corrected planting report was resubmitted and is pending MENRO Staff verification.",
        relatedRecordType: "plantingReport",
        relatedRecordId: parentId,
        relatedSubrecordId: id,
        createdAt: now,
      });
      // Same staff alert as create, for the NEW photos only; the id is unique per round.
      const newPhotoFlags = collectSuspiciousFlags(uploadedPhotos);
      if (newPhotoFlags.length > 0) {
        staffRecipients.forEach((recipient) => createNotificationInTransaction(transaction, {
          notificationId: `planting_evidence_flagged_${parentId}_${id}_${resubmissionCount}_${recipient.id}`,
          recipientUserId: recipient.id,
          type: "planting_evidence_flagged",
          title: "Planting Evidence Requires Review",
          message: `Evidence submitted by ${submitterName} has verification findings requiring Staff review.`,
          relatedRecordType: "plantingReport",
          relatedRecordId: parentId,
          relatedSubrecordId: id,
          createdAt: now,
          details: { suspiciousFlags: newPhotoFlags, resubmissionCount },
        }));
      }
    });
    persisted = true;
    const doc = await reportCollection.doc(parentId).get();
    return reportDetails(doc.id, doc.data());
  } catch (error) {
    if (persisted) throw error;
    // Only NEW uploads from this attempt are cleaned up. Kept and removed
    // evidence objects are never deleted.
    for (const uploadedPhoto of uploadedPhotos) {
      if (!uploadedPhoto?.photoPath) continue;
      try {
        await deletePlantingPhoto(uploadedPhoto.photoPath);
      } catch (cleanupError) {
        console.error("Failed to clean up uploaded planting photo:", cleanupError);
      }
    }
    throw error;
  }
};


// --------------------------------
// GET ALL PLANTING REPORTS
// --------------------------------
const getAllPlantingReports = async (
  {
    verificationStatus,
    participantId,
    distributionId,
  } = {}
) => {
  const snapshot =
    await reportCollection.get();

  let reports =
    snapshot.docs.map(withWorkflowStatus);

  if (verificationStatus) {
    reports =
      reports.filter(
        (report) =>
          report
            .verificationStatus
            ?.toLowerCase() ===
          verificationStatus
            .toLowerCase()
      );
  }

  if (participantId) {
    reports =
      reports.filter(
        (report) =>
          report.participantId ===
          participantId
      );
  }

  if (distributionId) {
    reports =
      reports.filter(
        (report) =>
          report.distributionId ===
          distributionId
      );
  }

  reports.sort((a, b) => {
    const aSeconds =
      a.createdAt?._seconds ??
      a.createdAt?.seconds ??
      0;

    const bSeconds =
      b.createdAt?._seconds ??
      b.createdAt?.seconds ??
      0;

    return (
      bSeconds -
      aSeconds
    );
  });

  // Staff/Admin-only listing (route RBAC). The `participantId` here is a
  // filter, not the viewer, so participant redaction must not be applied —
  // doing so blanked submitter name, barangay, organization and contact
  // details for Staff and Admin.
  return Promise.all(reports.map((report) =>
    report.reportType === "parent" ? reportDetails(report.id, report) : report
  ));
  };


// --------------------------------
// GET PLANTING REPORT BY ID
// --------------------------------
const getPlantingReportById =
  async (id) => {
    const doc =
      await reportRefFor(id)
        .get();

    if (!doc.exists) {
      throw new Error(
        "Planting report not found."
      );
    }

    return reportDetails(doc.id, withWorkflowStatus(doc));
  };


// --------------------------------
// GET REPORTS OF
// CURRENT PARTICIPANT
// --------------------------------
const getPlantingReportsByParticipantId =
  async (participantId) => {
    const [ownedSnapshot, contributionSnapshot, participantSnapshot] = await Promise.all([
      reportCollection
        .where(
          "participantId",
          "==",
          participantId
        )
        .get(),
      contributionCollection.where("contributorId", "==", participantId).get(),
      db.collection("eventParticipants").get(),
    ]);

    const reportsById = new Map(
      ownedSnapshot.docs.map((doc) => [doc.id, withWorkflowStatus(doc)])
    );
    const contributedReportIds = [...new Set(
      contributionSnapshot.docs.map((doc) => doc.data().reportId).filter(Boolean)
    )].filter((id) => !reportsById.has(id));
    const contributedDocs = await Promise.all(
      contributedReportIds.map((id) => reportCollection.doc(id).get())
    );
    contributedDocs
      .filter((doc) => doc.exists)
      .forEach((doc) => reportsById.set(doc.id, withWorkflowStatus(doc)));
    const authorizedEventIds = new Set(participantSnapshot.docs
      .filter((doc) => {
        const participant = doc.data();
        return participant.userId === participantId || participant.participantId === participantId || doc.id === participantId;
      })
      .map((doc) => doc.data().eventId).filter(Boolean));
    if (authorizedEventIds.size) {
      const sharedSnapshot = await reportCollection.get();
      sharedSnapshot.docs.filter((doc) => authorizedEventIds.has(doc.data().eventId))
        .forEach((doc) => reportsById.set(doc.id, withWorkflowStatus(doc)));
    }

    const reports = [...reportsById.values()];

    reports.sort((a, b) => {
      const aSeconds =
        a.createdAt?._seconds ??
        a.createdAt?.seconds ??
        0;

      const bSeconds =
        b.createdAt?._seconds ??
        b.createdAt?.seconds ??
        0;

      return (
        bSeconds -
        aSeconds
      );
    });

    const detailed = await Promise.all(reports.map((report) =>
      report.reportType === "parent" ? reportDetails(report.id, report) : report
    ));
    return detailed.map((report) => participantSafeReport(report, participantId));
  };


// --------------------------------
// STAFF APPROVE
// PLANTING REPORT
// --------------------------------
const approvePlantingReport =
  async (
    id,
    approvedBy,
    remarks,
    reviewedByName,
    reviewerRole = "staff"
  ) => {
    const contributionRef = contributionCollection.doc(id);
    const contributionDoc = await contributionRef.get();
    if (contributionDoc.exists) {
      let parentId = "";
      await db.runTransaction(async (transaction) => {
        const currentDoc = await transaction.get(contributionRef);
        if (!currentDoc.exists) throw new Error("Planting report submission not found.");
        const current = currentDoc.data();
        if (current.staffReviewStatus !== "Pending Review") {
          throw new Error("Only submissions pending Staff review can be accepted.");
        }
        if (current.staffApprovalRequired === true && reviewerRole !== "staff") {
          throw new Error("New planting report submissions may only be accepted by MENRO Staff.");
        }
        parentId = current.reportId;
        const parentRef = reportRefFor(parentId);
        const parentDoc = await transaction.get(parentRef);
        if (!parentDoc.exists) throw new Error("Planting report not found.");
        const parent = parentDoc.data();
        const quantity = Number(current.quantity || 0);
        const accepted = Number(parent.acceptedQuantity || 0) + quantity;
        const pending = Math.max(0, Number(parent.pendingReviewQuantity || 0) - quantity);
        const released = Number(parent.quantityReleased || 0);
        const active = Number(parent.activeSubmittedQuantity ?? parent.quantityPlanted ?? 0);
        const reportingProgress = released > 0 && accepted >= released && pending === 0
          ? "Completed"
          : released > 0 && active >= released && pending > 0
            ? "Fully Reported — Awaiting Review"
            : active > 0 ? "Partial" : "Awaiting Submission";
        const now = Timestamp.now();
        const earlyMonitoring = reportingProgress === "Completed" && !parent.earlyMonitoring
          ? buildEarlyMonitoringPolicy({
            originalSubmittedAt: parent.earlyMonitoringOriginalSubmittedAt ||
              (activationState().enabled ? now : parent.createdAt),
            verifiedAt: now,
            officialOpeningDate: shiftCalendarDate(String(parent.plantingDate || parent.eventDate || ""), 14),
          }) : null;
        transaction.update(contributionRef, {
          staffReviewStatus: "Accepted", reviewedBy: approvedBy,
          reviewedByName: reviewedByName || "", reviewedAt: now,
          reviewRemarks: remarks?.trim() || "", updatedAt: now,
        });
        transaction.update(parentRef, {
          acceptedQuantity: accepted, pendingReviewQuantity: pending,
          reportingProgress,
          verificationStatus: reportingProgress,
          updatedAt: now,
          ...(earlyMonitoring ? { earlyMonitoring, earlyMonitoringVerifiedAt: now } : {}),
        });
        if (earlyMonitoring?.applicable) createNotificationInTransaction(transaction, {
          notificationId: `early_monitoring_scheduled_${parentId}`,
          recipientUserId: parent.participantId,
          type: "early_monitoring_scheduled", title: "Early Monitoring Scheduled",
          message: `Early Survival Monitoring opens on ${earlyMonitoring.openingDate}.`,
          relatedRecordType: "monitoring", relatedRecordId: parentId, createdAt: now,
          details: { openingDate: earlyMonitoring.openingDate, deadlineDate: earlyMonitoring.deadlineDate },
        });
        createVerificationLogInTransaction(transaction, {
          plantingReportId: parentId, submissionId: id, action: "Staff Acceptance",
          previousStatus: "Pending Review", newStatus: "Accepted",
          performedBy: approvedBy, performedByRole: reviewerRole,
          remarks: remarks?.trim() || "", createdAt: now,
        });
        createNotificationInTransaction(transaction, {
          recipientUserId: current.contributorId || current.participantId,
          notificationId: `planting_report_accepted_${parentId}_${id}_${current.contributorId || current.participantId}`,
          type: "planting_report_accepted", title: "Planting report submission accepted",
          message: "Your planting report submission was accepted.",
          relatedRecordType: "plantingReport", relatedRecordId: parentId,
          relatedSubrecordId: id, createdAt: now,
        });
      });
      return getPlantingReportById(parentId);
    }
    const reportRef =
      reportRefFor(id);

    await db.runTransaction(
      async (transaction) => {
        const reportDoc =
          await transaction.get(
            reportRef
          );

        if (
          !reportDoc.exists
        ) {
          throw new Error(
            "Planting report not found."
          );
        }

        const currentReport =
          reportDoc.data();

        if (currentReport.staffApprovalRequired === true && reviewerRole !== "staff") {
          throw new Error("New planting reports may only be approved by MENRO Staff.");
        }

        if (workflowStatus(currentReport.verificationStatus) !== "Pending Review") {
          throw new Error(
            "Only pending review planting reports can be approved."
          );
        }

        const now =
          Timestamp.now();

        const earlyMonitoring = buildEarlyMonitoringPolicy({
          originalSubmittedAt: currentReport.earlyMonitoringOriginalSubmittedAt || currentReport.createdAt,
          verifiedAt: now,
          officialOpeningDate: shiftCalendarDate(String(currentReport.plantingDate || ""), 14),
        });

        transaction.update(
          reportRef,
          {
            verificationStatus:
              "Approved",

            reviewedBy: approvedBy,
            reviewedByName: reviewedByName || "",
            reviewedAt: now,

            approvedBy,

            approvalRemarks:
              remarks?.trim() ||
              "",

            approvedAt:
              now,

            rejectedBy:
              "",

            rejectionRemarks:
              "",

            rejectedAt:
              null,

            updatedAt:
              now,
            ...(earlyMonitoring ? { earlyMonitoring, earlyMonitoringVerifiedAt: now } : {}),
          }
        );

        createVerificationLogInTransaction(
          transaction,
          {
            plantingReportId:
              id,

            action:
              "Staff Approval",

            previousStatus:
              currentReport.verificationStatus,

            newStatus:
              "Approved",

            performedBy:
              approvedBy,

            performedByRole:
              "staff",

            remarks:
              remarks?.trim() ||
              "",

            createdAt:
              now,
          }
        );
        createNotificationInTransaction(transaction, {
          recipientUserId: currentReport.participantId,
          notificationId: `planting_report_approved_${id}_${currentReport.participantId}`,
          type: "planting_report_approved",
          title: "Planting report approved",
          message: "Your planting report has been approved.",
          relatedRecordType: "plantingReport",
          relatedRecordId: id,
          createdAt: now,
        });
        if (earlyMonitoring?.applicable) createNotificationInTransaction(transaction, {
          notificationId: `early_monitoring_scheduled_${id}`,
          recipientUserId: currentReport.participantId,
          type: "early_monitoring_scheduled", title: "Early Monitoring Scheduled",
          message: `Early Survival Monitoring opens on ${earlyMonitoring.openingDate}.`,
          relatedRecordType: "monitoring", relatedRecordId: id, createdAt: now,
          details: { openingDate: earlyMonitoring.openingDate, deadlineDate: earlyMonitoring.deadlineDate },
        });
      }
    );

    const updatedDoc =
      await reportRef.get();

    return withWorkflowStatus(updatedDoc);
  };


// --------------------------------
// STAFF REJECT
// PLANTING REPORT
// --------------------------------
const rejectPlantingReport =
  async (
    id,
    rejectedBy,
    remarks,
    reviewedByName,
    reviewerRole = "staff"
  ) => {
    if (typeof remarks !== "string" || !remarks.trim()) {
      throw new Error("Rejection reason is required.");
    }
    const contributionRef = contributionCollection.doc(id);
    const contributionDoc = await contributionRef.get();
    if (contributionDoc.exists) {
      let parentId = "";
      await db.runTransaction(async (transaction) => {
        const currentDoc = await transaction.get(contributionRef);
        if (!currentDoc.exists) throw new Error("Planting report submission not found.");
        const current = currentDoc.data();
        if (current.staffReviewStatus !== "Pending Review") {
          throw new Error("Only submissions pending Staff review can be rejected.");
        }
        if (current.staffApprovalRequired === true && reviewerRole !== "staff") {
          throw new Error("New planting report submissions may only be rejected by MENRO Staff.");
        }
        parentId = current.reportId;
        const parentRef = reportRefFor(parentId);
        const eventRef = db.collection(EVENT_COLLECTION).doc(current.eventId);
        const [parentDoc, eventDoc] = await Promise.all([
          transaction.get(parentRef), transaction.get(eventRef),
        ]);
        if (!parentDoc.exists || !eventDoc.exists) throw new Error("Planting report not found.");
        const parent = parentDoc.data();
        const event = eventDoc.data();
        const quantity = Number(current.quantity || 0);
        const inventoryId = current.inventoryId;
        const recorded = { ...(event.recordedSeedlingsByInventory || {}) };
        recorded[inventoryId] = Math.max(0, Number(recorded[inventoryId] || 0) - quantity);
        const nextActive = Math.max(0, Number(parent.activeSubmittedQuantity ?? parent.quantityPlanted ?? 0) - quantity);
        const nextPending = Math.max(0, Number(parent.pendingReviewQuantity || 0) - quantity);
        const released = Number(parent.quantityReleased || event.seedlingTotalQuantity || 0);
        const accepted = Number(parent.acceptedQuantity || 0);
        const reportingProgress = released > 0 && accepted >= released && nextPending === 0
          ? "Completed"
          : released > 0 && nextActive >= released && nextPending > 0
            ? "Fully Reported — Awaiting Review"
            : nextActive === 0 && accepted === 0
              ? "Awaiting Submission"
              : nextActive > 0 ? "Partial" : "Awaiting Submission";
        const now = Timestamp.now();
        transaction.update(contributionRef, {
          staffReviewStatus: "Rejected", reviewedBy: rejectedBy,
          reviewedByName: reviewedByName || "", reviewedAt: now,
          rejectionReason: remarks.trim(), updatedAt: now,
        });
        transaction.update(eventRef, {
          recordedSeedlingsByInventory: recorded,
          recordedSeedlingQuantity: Math.max(0, Number(event.recordedSeedlingQuantity || 0) - quantity),
          remainingSeedlingQuantity: Math.min(Number(event.seedlingTotalQuantity || 0),
            Number(event.remainingSeedlingQuantity || 0) + quantity),
          updatedAt: now,
        });
        transaction.update(parentRef, {
          quantityPlanted: nextActive, activeSubmittedQuantity: nextActive,
          pendingReviewQuantity: nextPending,
          rejectedQuantity: Number(parent.rejectedQuantity || 0) + quantity,
          remainingAvailableQuantity: Math.max(0, released - nextActive),
          reportingProgress,
          verificationStatus: reportingProgress,
          updatedAt: now,
        });
        createVerificationLogInTransaction(transaction, {
          plantingReportId: parentId, submissionId: id, action: "Staff Rejection",
          previousStatus: "Pending Review", newStatus: "Rejected",
          performedBy: rejectedBy, performedByRole: reviewerRole, remarks: remarks.trim(), createdAt: now,
        });
        createNotificationInTransaction(transaction, {
          recipientUserId: current.contributorId || current.participantId,
          // A resubmitted submission can be rejected again; keep each round's
          // notification id unique (first-round ids are unchanged).
          notificationId: `planting_report_rejected_${parentId}_${id}_${current.contributorId || current.participantId}${
            Number(current.resubmissionCount || 0) > 0 ? `_r${Number(current.resubmissionCount)}` : ""}`,
          type: "planting_report_rejected", title: "Planting report submission rejected",
          message: `Your planting report submission was rejected. Reason: ${remarks.trim()}`,
          relatedRecordType: "plantingReport", relatedRecordId: parentId,
          relatedSubrecordId: id, createdAt: now,
        });
      });
      return getPlantingReportById(parentId);
    }
    const reportRef =
      reportRefFor(id);

    await db.runTransaction(
      async (transaction) => {
        const reportDoc =
          await transaction.get(
            reportRef
          );

        if (
          !reportDoc.exists
        ) {
          throw new Error(
            "Planting report not found."
          );
        }

        const currentReport =
          reportDoc.data();

        if (currentReport.staffApprovalRequired === true && reviewerRole !== "staff") {
          throw new Error("New planting reports may only be rejected by MENRO Staff.");
        }

        if (workflowStatus(currentReport.verificationStatus) !== "Pending Review") {
          throw new Error(
            "Only pending review planting reports can be rejected."
          );
        }

        const now =
          Timestamp.now();

        transaction.update(
          reportRef,
          {
            verificationStatus:
              "Rejected",

            reviewedBy: rejectedBy,
            reviewedByName: reviewedByName || "",
            reviewedAt: now,

            rejectedBy,

            rejectionRemarks:
              remarks.trim(),

            rejectedAt:
              now,

            approvedBy:
              "",

            approvalRemarks:
              "",

            approvedAt:
              null,

            updatedAt:
              now,
          }
        );

        createVerificationLogInTransaction(
          transaction,
          {
            plantingReportId:
              id,

            action:
              "Staff Rejection",

            previousStatus:
              currentReport.verificationStatus,

            newStatus:
              "Rejected",

            performedBy:
              rejectedBy,

            performedByRole:
              "staff",

            remarks:
              remarks.trim(),

            createdAt:
              now,
          }
        );
        createNotificationInTransaction(transaction, {
          recipientUserId: currentReport.participantId,
          notificationId: `planting_report_rejected_${id}_${currentReport.participantId}`,
          type: "planting_report_rejected",
          title: "Planting report rejected",
          message: `Your planting report was rejected. Reason: ${remarks.trim()}`,
          relatedRecordType: "plantingReport",
          relatedRecordId: id,
          createdAt: now,
        });
      }
    );

    const updatedDoc =
      await reportRef.get();

    return withWorkflowStatus(updatedDoc);
  };


// --------------------------------
// GET VERIFICATION HISTORY
// --------------------------------
const getPlantingReportVerificationLogs =
  async (id) => {
    const reportDoc =
      await reportRefFor(id)
        .get();

    if (
      !reportDoc.exists
    ) {
      throw new Error(
        "Planting report not found."
      );
    }

    return await getVerificationLogsByPlantingReportId(
      id
    );
  };


module.exports = {
  createPlantingReport,
  resubmitPlantingReport,
  getAllPlantingReports,
  getPlantingReportById,
  getPlantingReportsByParticipantId,
  participantSafeReport,
  participantCanAccessReport,
  approvePlantingReport,
  rejectPlantingReport,
  getPlantingReportVerificationLogs,
  assertReportableEvent,
  eventStartDate,
};
