import type PDFDocument from "pdfkit";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import { COMPANY } from "../config/company.js";

/** Layout, colours, letterhead and footer shared by the company's A4 PDFs. */

export const INK = "#111827";
export const MUTED = "#6b7280";
export const LINE = "#e5e7eb";
export const SHADE = "#f9fafb";
export const GREEN = "#009a17"; // From the logo
export const AMBER = "#ffb900"; // From the logo

export const LEFT = 50;
export const RIGHT = 545;
export const WIDTH = RIGHT - LEFT;
export const TOP = 50;
export const BOTTOM = 770; // Content stops here; the footer sits below

/** Buffered, so page numbers can be added at the end by drawFooters */
export const PAGE_OPTIONS = {
  size: "A4",
  margins: { top: TOP, bottom: 841.89 - BOTTOM, left: LEFT, right: 50 },
  bufferPages: true,
};

// Same relative location from src/utils (dev) and dist/src/utils (built)
const logoPath = ["../../assets/logo.png", "../../../assets/logo.png"]
  .map((path) => fileURLToPath(new URL(path, import.meta.url)))
  .find((path) => existsSync(path));
if (!logoPath) {
  console.error("assets/logo.png not found: PDFs will show the company name");
}

/** Dates are stored as midnight UTC of the chosen day. */
export function formatDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Payments can carry a time, so their day is the one in Kenya. */
export function formatPaymentDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Africa/Nairobi",
  });
}

/** Logo, company details and title on the first page. Content starts at y = 190. */
export function drawLetterhead(
  doc: InstanceType<typeof PDFDocument>,
  title: string,
  reference: string
): void {
  if (logoPath) {
    doc.image(logoPath, LEFT, 40, { height: 72 });
  } else {
    doc.font("Helvetica-Bold").fontSize(20).fillColor(INK);
    doc.text(COMPANY.name, LEFT, 60, { lineBreak: false });
  }
  doc.font("Helvetica-Bold").fontSize(10).fillColor(INK);
  doc.text(COMPANY.name, LEFT + 260, 48, { width: WIDTH - 260, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor(MUTED);
  for (const line of [COMPANY.address, COMPANY.phone, COMPANY.email]) {
    doc.text(line, LEFT + 260, doc.y + 2, { width: WIDTH - 260, align: "right" });
  }
  doc.rect(LEFT, 126, WIDTH, 2.5).fill(GREEN);
  doc.rect(LEFT, 126, 90, 2.5).fill(AMBER);

  doc.font("Helvetica-Bold").fontSize(22).fillColor(INK);
  doc.text(title, LEFT, 146, { characterSpacing: 1, lineBreak: false });
  doc.font("Helvetica").fontSize(12).fillColor(MUTED);
  doc.text(reference, LEFT + 260, 153, { width: WIDTH - 260, align: "right" });
}

/** Company contacts and page numbers on every page, and an optional watermark. */
export function drawFooters(
  doc: InstanceType<typeof PDFDocument>,
  watermark?: string
): void {
  const { count } = doc.bufferedPageRange();
  for (let page = 0; page < count; page++) {
    doc.switchToPage(page);
    doc.page.margins.bottom = 0; // Otherwise writing down here adds a page
    if (watermark) {
      doc.save();
      doc.rotate(-35, { origin: [297, 420] });
      doc.font("Helvetica-Bold").fontSize(130).fillColor("#dc2626");
      doc.fillOpacity(0.12);
      doc.text(watermark, 0, 365, { width: 595, align: "center" });
      doc.restore();
    }
    doc.moveTo(LEFT, 790).lineTo(RIGHT, 790).lineWidth(0.5).stroke(LINE);
    doc.font("Helvetica").fontSize(8).fillColor(MUTED);
    doc.text(
      `${COMPANY.name}  |  ${COMPANY.phone}  |  ${COMPANY.email}`,
      LEFT,
      798,
      { width: 380, lineBreak: false }
    );
    doc.text(`Page ${page + 1} of ${count}`, RIGHT - 100, 798, {
      width: 100,
      align: "right",
      lineBreak: false,
    });
  }
}
