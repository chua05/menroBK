const fs = require("node:fs");
const path = require("node:path");
const PDFDocument = require("pdfkit");
const {
  AlignmentType, BorderStyle, Document, Footer, Header, ImageRun, PageNumber,
  PageOrientation, Packer, Paragraph, ShadingType, Table, TableCell, TableRow,
  TextRun, WidthType,
} = require("docx");

const LOGO = path.join(__dirname, "../assets/report-template-logo.png");
const COLORS = { navy: "17365D", green: "11623F", gray: "62716A", text: "17251E", light: "EEF3F0", white: "FFFFFF", line: "CBD5D0" };
const REPORTS = {
  "seedling-distribution": {
    title: "Seedling Distribution Report", description: "Actual releases and quantities distributed to approved recipients.", basis: "Completed releases only. Quantities reflect seedlings released, not requested or approved stock.",
    stats: ["Seedlings released", "Completed releases", "Distinct species", "Barangays served"],
    columns: [["Release Date", "date"], ["Request ID", "requestId"], ["Requester / Organization", "participant"], ["Barangay", "barangay"], ["Species", "species"], ["Qty. Released", "quantityReleased"], ["Release Method", "releaseMethod"], ["Released By", "releasedBy"]],
    weights: [0.9, 1, 1.6, 1.1, 1.2, 0.8, 1.15, 1.1],
  },
  "planting-activity": {
    title: "Planting Activity Report", description: "Planting accomplishments, event and site coverage, verification, and submitted evidence.", basis: "Planting entries and their current verification status are shown from the generated report snapshot. Photographs are retrieved only through MENRO's protected evidence access checks.",
    stats: ["Verified trees planted", "Planting reports", "Planting sites", "Barangays covered"],
    columns: [["Planting Date", "date"], ["Planting Report ID", "reportId"], ["Participant / Organization", "participant"], ["Activity / Event", "eventName"], ["Site / Barangay", "siteBarangay"], ["Tree Species", "species"], ["Qty. Planted", "quantityPlanted"], ["Verification Status", "status"]],
    weights: [0.9, 1.1, 1.45, 1.3, 1.35, 1.1, 0.75, 1.1],
  },
  "tree-monitoring": {
    title: "Tree Monitoring Report", description: "Official monitoring observations, tree conditions, and survival results.", basis: "Validated monitoring observations are included. Unavailable values remain blank; survival is calculated from the eligible recorded observation.",
    stats: ["Official observations", "Trees checked", "Surviving trees", "Weighted survival rate"],
    columns: [["Monitoring Date", "date"], ["Monitoring ID", "monitoringId"], ["Planting Report", "reportId"], ["Healthy", "healthyCount"], ["Damaged", "damagedCount"], ["Dead", "deadCount"], ["Total Checked", "totalMonitored"], ["Survival Rate", "survivalRate"], ["Approval", "workflowStatus"]],
    weights: [1, 1.15, 1.3, 0.65, 0.75, 0.55, 0.85, 0.8, 1.1],
  },
  participant: {
    title: "Participant Report", description: "Participant activity and recorded contributions for the selected period.", basis: "Only authorized participant activity fields are included. Contact information and email addresses are excluded.",
    stats: ["Participants", "Planting activities", "Seedlings planted", "Events covered"],
    columns: [["Participant ID", "participantId"], ["Role / Type", "participantType"], ["Event", "eventName"], ["Event Date", "eventDate"], ["Planting Site", "site"], ["Species", "species"], ["Qty. Planted", "quantityPlanted"], ["Joined", "joinedAt"]],
    weights: [1.25, 1, 1.45, 0.95, 1.35, 1.15, 0.85, 0.9],
  },
  monthly: {
    title: "Monthly Report", description: "Monthly implementation overview and breakdown by week.", basis: "Weekly totals are grouped by the actual dates of recorded requests, completed releases, verified plantings, and monitoring.",
    stats: ["Seedlings released", "Verified trees planted", "Verified reports", "Official survival rate"],
    columns: [["Week / Date Range", "periodLabel"], ["Seedlings Released", "quantityReleased"], ["Verified Trees Planted", "verifiedTrees"], ["Verified Reports", "verifiedReports"], ["Official Trees Checked", "totalMonitored"], ["Barangays Covered", "barangaysCovered"], ["Remarks", "remarks"]],
    weights: [1.4, 1, 1.1, 0.8, 1, 0.9, 1.25],
  },
  annual: {
    title: "Annual Report", description: "Yearly reforestation program performance based on system records.", basis: "Monthly totals use the report snapshot. Survival is weighted from eligible observation counts; months without data are shown as unavailable.",
    stats: ["Annual seedlings released", "Verified trees planted", "Barangays covered", "Official survival rate"],
    columns: [["Month", "periodLabel"], ["Seedlings Released", "quantityReleased"], ["Verified Trees Planted", "verifiedTrees"], ["Verified Reports", "verifiedReports"], ["Official Trees Checked", "totalMonitored"], ["Survival Rate", "survivalRate"], ["Barangays Covered", "barangaysCovered"]],
    weights: [1.1, 1, 1.15, 0.85, 1.1, 0.9, 1],
  },
  "event-participation": {
    title: "Participant Report", description: "Participant activity and recorded contributions for the selected period.", basis: "Only authorized participant activity fields are included. Contact information and email addresses are excluded.",
    stats: ["Participants", "Planting activities", "Seedlings planted", "Events covered"],
    columns: [["Participant ID", "participantId"], ["Role / Type", "participantType"], ["Event", "eventName"], ["Event Date", "eventDate"], ["Planting Site", "site"], ["Species", "species"], ["Qty. Planted", "quantityPlanted"], ["Joined", "joinedAt"]],
    weights: [1.25, 1, 1.45, 0.95, 1.35, 1.15, 0.85, 0.9],
  },
};

function value(row, key) {
  const raw = row?.[key];
  if (raw === null || raw === undefined || raw === "") return "—";
  if (key === "survivalRate" && Number.isFinite(Number(raw))) return `${Number(raw).toFixed(1)}%`;
  return String(raw);
}

function reportTitle(type) { return REPORTS[type]?.title || "MENRO System Report"; }

function cell(text, { header = false, bold = false, align = AlignmentType.LEFT, fill, color, size } = {}) {
  return new TableCell({
    margins: { top: 90, bottom: 90, left: 90, right: 90 },
    shading: { type: ShadingType.CLEAR, fill: fill || (header ? COLORS.green : COLORS.white) },
    borders: Object.fromEntries(["top", "bottom", "left", "right"].map(side => [side, { style: BorderStyle.SINGLE, size: 4, color: COLORS.line }])),
    children: [new Paragraph({ alignment: align, children: [new TextRun({ text: String(text ?? "—"), bold: header || bold, size: size || 14, color: color || (header ? COLORS.white : COLORS.text), font: "Aptos" })] })],
  });
}

function dataTable(headers, rows, weights = []) {
  const all = [new TableRow({ tableHeader: true, cantSplit: true, children: headers.map(label => cell(label, { header: true })) }),
    ...rows.map(row => new TableRow({ cantSplit: true, children: row.map(item => cell(item)) }))];
  const resolved = headers.map((_, index) => Number(weights[index] || 1));
  const total = resolved.reduce((sum, weight) => sum + weight, 0);
  const columnWidths = resolved.map(weight => Math.round(15000 * weight / total));
  columnWidths[columnWidths.length - 1] += 15000 - columnWidths.reduce((sum, width) => sum + width, 0);
  return new Table({ width: { size: 15000, type: WidthType.DXA }, columnWidths, rows: all });
}

function heading(text, size = 28, color = COLORS.navy) {
  return new Paragraph({ spacing: { before: 180, after: 100 }, keepNext: true, children: [new TextRun({ text, bold: true, size, font: "Aptos Display", color })] });
}

function metadataTable(report) {
  const period = [report.filters?.dateFrom, report.filters?.dateTo].filter(Boolean).join(" to ") || "All available dates";
  const fields = [["REPORT ID", report.reportNumber || report.id], ["REPORT PERIOD", period], ["GENERATED ON", report.generatedAtDisplay], ["GENERATED BY", report.generatedByName || "MENRO Staff"]];
  return new Table({ width: { size: 15000, type: WidthType.DXA }, columnWidths: [2500, 4500, 3600, 4400], rows: [
    new TableRow({ children: fields.map(([label]) => cell(label, { bold: true })) }),
    new TableRow({ children: fields.map(([, content]) => cell(content, { bold: true })) }),
  ] });
}

function summaryTable(labels, values) {
  return new Table({ width: { size: 15000, type: WidthType.DXA }, columnWidths: [3750, 3750, 3750, 3750], rows: [
    new TableRow({ children: labels.map(label => cell(label.toUpperCase(), { bold: true, fill: "EAF2ED", color: COLORS.gray, size: 12 })) }),
    new TableRow({ children: values.map(item => cell(item, { bold: true, fill: "F7FAF8", color: COLORS.green, size: 24 })) }),
  ] });
}

function toDocx(report, rows, stats, photos = []) {
  const config = REPORTS[report.type] || REPORTS.participant;
  const logo = fs.readFileSync(LOGO);
  const header = new Header({ children: [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 0 }, children: [new ImageRun({ data: logo, transformation: { width: 48, height: 48 } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 0 }, children: [new TextRun({ text: "REPUBLIC OF THE PHILIPPINES", bold: true, size: 16, font: "Aptos", color: COLORS.gray })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 0 }, children: [new TextRun({ text: "MUNICIPALITY OF BULAN  |  SORSOGON", bold: true, size: 17, font: "Aptos", color: COLORS.navy })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, border: { bottom: { color: COLORS.green, space: 5, style: BorderStyle.SINGLE, size: 10 } }, children: [new TextRun({ text: "MUNICIPAL ENVIRONMENT AND NATURAL RESOURCES OFFICE", bold: true, size: 15, font: "Aptos", color: COLORS.green })] }),
  ] });
  const footer = new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, border: { top: { color: COLORS.green, space: 5, style: BorderStyle.SINGLE, size: 6 } }, children: [
    new TextRun({ text: "MENRO BULAN  •  SYSTEM-GENERATED REPORT TEMPLATE  |  Page ", size: 14, color: COLORS.gray, font: "Aptos" }),
    new TextRun({ children: [PageNumber.CURRENT], size: 14, color: COLORS.gray, font: "Aptos" }),
    new TextRun({ text: " of ", size: 14, color: COLORS.gray, font: "Aptos" }),
    new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 14, color: COLORS.gray, font: "Aptos" }),
    new TextRun({ text: "  •  Verify records before official release", size: 14, color: COLORS.gray, font: "Aptos" }),
  ] })] });
  const content = [
    heading(config.title, 34, COLORS.navy),
    new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: config.description, size: 18, font: "Aptos", color: COLORS.gray })] }),
    heading("REPORT SUMMARY", 20, COLORS.green),
    summaryTable(config.stats, stats),
    new Paragraph({ spacing: { before: 80, after: 90 }, children: [new TextRun({ text: config.basis, size: 15, font: "Aptos", color: COLORS.gray })] }),
    heading("REPORT DETAILS", 20, COLORS.green), metadataTable(report),
    heading(config.title === "Planting Activity Report" ? "PLANTING ACTIVITY RECORDS AND VERIFICATION" : "REPORT RECORDS", 20, COLORS.green),
    dataTable(config.columns.map(([label]) => label), rows.map(row => config.columns.map(([, key]) => value(row, key))), config.weights),
  ];
  if (report.type === "planting-activity") {
    content.push(heading("SUBMITTED PHOTOGRAPHIC EVIDENCE", 20, COLORS.green));
    if (!photos.length) content.push(new Paragraph({ children: [new TextRun({ text: "No photographs were available for the included planting reports.", italics: true, size: 16, color: COLORS.gray })] }));
    for (const photo of photos) {
      content.push(heading(`${photo.reportLabel} — ${photo.participant || "Participant not recorded"}`, 16, COLORS.navy));
      content.push(new Paragraph({ children: [new TextRun({ text: `Planting date: ${photo.plantingDate || "—"}    Site: ${photo.site || "—"}    Barangay: ${photo.barangay || "—"}    Species: ${photo.species || "—"}    Quantity: ${photo.quantity ?? "—"}    Verification: ${photo.status || "—"}`, size: 14, font: "Aptos", color: COLORS.text })] }));
      content.push(new Paragraph({ children: [new TextRun({ text: `GPS: ${photo.latitude ?? "Unavailable"}, ${photo.longitude ?? "Unavailable"}    Captured: ${photo.capturedAt || "Unavailable"}`, size: 13, color: COLORS.gray, font: "Aptos" })] }));
      if (photo.image && photo.imageType && photo.imageType !== "image/heic" && photo.imageType !== "image/heif") {
        const dims = photo.imageDimensions || { width: 4, height: 3 };
        const scale = Math.min(490 / dims.width, 320 / dims.height, 1);
        content.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data: photo.image, type: photo.imageType === "image/png" ? "png" : "jpg", transformation: { width: Math.max(1, Math.round(dims.width * scale)), height: Math.max(1, Math.round(dims.height * scale)) } })] }));
      } else {
        content.push(new Paragraph({ children: [new TextRun({ text: photo.missingReason || "Photograph unavailable; source evidence could not be retrieved.", italics: true, size: 14, color: COLORS.gray })] }));
      }
      content.push(new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text: `Evidence ${photo.photoIndex + 1} of ${photo.photoCount}`, size: 12, color: COLORS.gray, font: "Aptos" })] }));
    }
  }
  content.push(heading("PREPARED BY / REVIEW", 18, COLORS.green));
  content.push(new Table({ width: { size: 15000, type: WidthType.DXA }, columnWidths: [7500, 7500], rows: [
    new TableRow({ children: [cell("PREPARED BY", { bold: true }), cell("REVIEWED / NOTED BY", { bold: true })] }),
    new TableRow({ children: [cell(report.generatedByName || "MENRO Staff (system generated)", { bold: true }), cell(" ")] }),
  ] }));
  return Packer.toBuffer(new Document({
    styles: { default: { document: { run: { font: "Aptos", size: 18, color: COLORS.text }, paragraph: { spacing: { after: 80 } } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE }, margin: { top: 1788, bottom: 763, left: 907, right: 907, header: 260, footer: 260 } } }, headers: { default: header }, footers: { default: footer }, children: content }],
  }));
}

function toPdf(report, rows, stats, photos = []) {
  const config = REPORTS[report.type] || REPORTS.participant;
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margins: { top: 86, bottom: 48, left: 46, right: 46 }, bufferPages: true, autoFirstPage: false, info: { Title: config.title, Author: "Municipal Environment and Natural Resources Office, Bulan" } });
  const chunks = [];
  doc.on("data", chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  const width = 841.89, left = 46, right = width - 46;
  const pdfColor = value => `#${value}`;
  const startPage = () => { doc.addPage(); doc.y = 86; };
  const ensure = height => { if (doc.y + height > 548) startPage(); };
  const text = (value, options = {}) => { doc.x = left; return doc.text(String(value ?? "—"), { width: right - left, ...options }); };
  const drawTable = (headers, body) => {
    const weights = headers.map((_, index) => Number(config.weights?.[index] || 1));
    const totalWeight = weights.reduce((sum, item) => sum + item, 0);
    const widths = weights.map(item => (right - left) * item / totalWeight);
    const drawHeader = () => {
      let x = left, y = doc.y;
      headers.forEach((label, i) => { doc.rect(x, y, widths[i], 27).fill(pdfColor(COLORS.green)); doc.fillColor(pdfColor(COLORS.white)).font("Helvetica-Bold").fontSize(7).text(label, x + 4, y + 6, { width: widths[i] - 8, height: 18, ellipsis: true }); x += widths[i]; });
      doc.y = y + 27;
    };
    drawHeader();
    body.forEach(row => {
      const cells = row.map(String);
      const heights = cells.map((item, i) => Math.max(24, doc.font("Helvetica").fontSize(7).heightOfString(item, { width: widths[i] - 8 }) + 10));
      const height = Math.max(...heights);
      if (doc.y + height > 548) { startPage(); drawHeader(); }
      const y = doc.y; let x = left;
      cells.forEach((item, i) => { doc.rect(x, y, widths[i], height).fill(pdfColor(COLORS.white)).stroke(pdfColor(COLORS.line)); doc.fillColor(pdfColor(COLORS.text)).font("Helvetica").fontSize(7).text(item, x + 4, y + 5, { width: widths[i] - 8, height: height - 8 }); x += widths[i]; });
      doc.y = y + height; doc.x = left;
    });
  };
  startPage();
  const logo = fs.readFileSync(LOGO);
  doc.image(logo, left, 8, { width: 44, height: 44 });
  doc.fillColor(pdfColor(COLORS.gray)).font("Helvetica-Bold").fontSize(8).text("REPUBLIC OF THE PHILIPPINES", left + 52, 14, { width: right - left - 52, align: "center" });
  doc.fillColor(pdfColor(COLORS.navy)).fontSize(9).text("MUNICIPALITY OF BULAN  |  SORSOGON", left + 52, 26, { width: right - left - 52, align: "center" });
  doc.fillColor(pdfColor(COLORS.green)).fontSize(8).text("MUNICIPAL ENVIRONMENT AND NATURAL RESOURCES OFFICE", left + 52, 39, { width: right - left - 52, align: "center" });
  doc.moveTo(left, 58).lineTo(right, 58).lineWidth(1.5).strokeColor(pdfColor(COLORS.green)).stroke();
  doc.y = 76;
  doc.fillColor(pdfColor(COLORS.navy)).font("Helvetica-Bold").fontSize(18); text(config.title);
  doc.moveDown(0.25).fillColor(pdfColor(COLORS.gray)).font("Helvetica").fontSize(9); text(config.description);
  doc.moveDown(0.45).fillColor(pdfColor(COLORS.green)).font("Helvetica-Bold").fontSize(11); text("REPORT SUMMARY");
  const statWidth = (right - left) / 4, statY = doc.y + 4;
  config.stats.forEach((label, i) => { const x = left + i * statWidth; doc.rect(x, statY, statWidth, 42).fill(pdfColor(COLORS.light)).stroke(pdfColor(COLORS.line)); doc.fillColor(pdfColor(COLORS.gray)).font("Helvetica-Bold").fontSize(7).text(label.toUpperCase(), x + 7, statY + 6, { width: statWidth - 12 }); doc.fillColor(pdfColor(COLORS.green)).fontSize(14).text(String(stats[i] ?? "—"), x + 7, statY + 20, { width: statWidth - 12 }); });
  doc.y = statY + 51; doc.fillColor(pdfColor(COLORS.gray)).font("Helvetica").fontSize(7.5); text(config.basis);
  doc.moveDown(0.4).fillColor(pdfColor(COLORS.green)).font("Helvetica-Bold").fontSize(10); text("REPORT DETAILS");
  const period = [report.filters?.dateFrom, report.filters?.dateTo].filter(Boolean).join(" to ") || "All available dates";
  doc.moveDown(0.25).fillColor(pdfColor(COLORS.text)).font("Helvetica").fontSize(8);
  text(`REPORT ID  ${report.reportNumber || report.id}       REPORT PERIOD  ${period}       GENERATED ON  ${report.generatedAtDisplay}       GENERATED BY  ${report.generatedByName || "MENRO Staff"}`);
  doc.moveDown(0.45).fillColor(pdfColor(COLORS.green)).font("Helvetica-Bold").fontSize(10); text(report.type === "planting-activity" ? "PLANTING ACTIVITY RECORDS AND VERIFICATION" : "REPORT RECORDS");
  doc.moveDown(0.25);
  drawTable(config.columns.map(([label]) => label), rows.map(row => config.columns.map(([, key]) => value(row, key))));
  if (report.type === "planting-activity") {
    ensure(34); doc.moveDown(0.7).fillColor(pdfColor(COLORS.green)).font("Helvetica-Bold").fontSize(11); text("SUBMITTED PHOTOGRAPHIC EVIDENCE");
    for (const photo of photos) {
      ensure(78); doc.moveDown(0.35).fillColor(pdfColor(COLORS.navy)).font("Helvetica-Bold").fontSize(9); text(`${photo.reportLabel} — ${photo.participant || "Participant not recorded"}`);
      doc.moveDown(0.2).fillColor(pdfColor(COLORS.text)).font("Helvetica").fontSize(7.5); text(`Planting date: ${photo.plantingDate || "—"}    Site: ${photo.site || "—"}    Barangay: ${photo.barangay || "—"}    Species: ${photo.species || "—"}    Quantity: ${photo.quantity ?? "—"}    Verification: ${photo.status || "—"}`);
      text(`GPS: ${photo.latitude ?? "Unavailable"}, ${photo.longitude ?? "Unavailable"}    Captured: ${photo.capturedAt || "Unavailable"}`);
      if (photo.image && photo.imageType && !["image/heic", "image/heif"].includes(photo.imageType)) {
        const dims = photo.imageDimensions || { width: 4, height: 3 };
        const scale = Math.min((right - left) / dims.width, 280 / dims.height, 1);
        const imageWidth = dims.width * scale, imageHeight = dims.height * scale;
        ensure(imageHeight + 35); doc.image(photo.image, left + (right - left - imageWidth) / 2, doc.y + 4, { width: imageWidth, height: imageHeight, fit: [right - left, 280], align: "center", valign: "center" });
        doc.y += imageHeight + 7;
      } else { doc.moveDown(0.2).fillColor(pdfColor(COLORS.gray)).font("Helvetica-Oblique").fontSize(8); text(photo.missingReason || "Photograph unavailable; source evidence could not be retrieved."); }
      doc.moveDown(0.2).fillColor(pdfColor(COLORS.gray)).font("Helvetica").fontSize(7); text(`Evidence ${photo.photoIndex + 1} of ${photo.photoCount}`);
    }
  }
  ensure(80); doc.moveDown(0.6).fillColor(pdfColor(COLORS.green)).font("Helvetica-Bold").fontSize(10); text("PREPARED BY / REVIEW");
  doc.moveDown(0.3).fillColor(pdfColor(COLORS.gray)).font("Helvetica-Bold").fontSize(8); text(`PREPARED BY: ${report.generatedByName || "MENRO Staff (system generated)"}                                      REVIEWED / NOTED BY: __________________________`);
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.moveTo(left, 564).lineTo(right, 564).lineWidth(0.6).strokeColor(pdfColor(COLORS.green)).stroke();
    const bottomMargin = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    doc.fillColor(pdfColor(COLORS.gray)).font("Helvetica").fontSize(7).text(`MENRO BULAN  •  SYSTEM-GENERATED REPORT TEMPLATE  |  Page ${i + 1} of ${range.count}  •  Verify records before official release`, left, 572, { width: right - left, align: "center" });
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return finished;
}

module.exports = { REPORTS, reportTitle, toDocx, toPdf };
