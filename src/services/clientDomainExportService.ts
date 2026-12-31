import PDFDocument from "pdfkit";
import { Buffer } from "buffer";
import { COMPANY } from "../config/company.js";
import {
  BOTTOM,
  drawFooters,
  drawLetterhead,
  formatDate,
  INK,
  LEFT,
  LINE,
  MUTED,
  PAGE_OPTIONS,
  RIGHT,
  SHADE,
  TOP,
  WIDTH,
} from "../utils/companyPdf.js";
import { csvCell } from "../utils/csv.js";
import {
  describeDaysLeft,
  DUE_DAYS,
  nairobiToday,
  type ClientDomainWithDays,
} from "./clientDomainService.js";

/** The Clients Domains list as PDF and CSV. */

const COLUMNS = [
  { label: "#", x: LEFT + 8, width: 24 },
  { label: "Client", x: LEFT + 34, width: 160 },
  { label: "Domain", x: LEFT + 202, width: 130 },
  { label: "Renewal date", x: LEFT + 340, width: 86 },
  { label: "Due", x: LEFT + 430, width: 60 },
] as const;
const PADDING = 7;

function dueColor(daysLeft: number): string {
  if (daysLeft < 0) return "#dc2626";
  return daysLeft <= DUE_DAYS ? "#b45309" : INK;
}

export function buildDomainsPdf(
  domains: ClientDomainWithDays[]
): Promise<Buffer> {
  const doc = new PDFDocument({
    ...PAGE_OPTIONS,
    info: { Title: "Clients Domains", Author: COMPANY.name },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  drawLetterhead(doc, "CLIENTS DOMAINS", formatDate(nairobiToday()));

  let y = 190;
  const tableHeader = (): void => {
    doc.rect(LEFT, y, WIDTH, 24).fill(INK);
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#ffffff");
    for (const { label, x, width } of COLUMNS) {
      doc.text(label, x, y + 8, { width });
    }
    y += 24;
  };
  tableHeader();

  domains.forEach((domain, index) => {
    const cells = [
      String(index + 1),
      domain.client.companyName,
      domain.domainName,
      formatDate(domain.renewalDate),
      describeDaysLeft(domain.daysLeft),
    ];
    doc.font("Helvetica").fontSize(9.5);
    const rowHeight =
      Math.max(
        ...COLUMNS.map(({ width }, i) =>
          doc.heightOfString(cells[i] ?? "", { width })
        )
      ) +
      PADDING * 2;
    if (y + rowHeight > BOTTOM) {
      doc.addPage();
      y = TOP;
      tableHeader();
      doc.font("Helvetica").fontSize(9.5);
    }
    if (index % 2 === 1) {
      doc.rect(LEFT, y + 0.5, WIDTH, rowHeight - 0.5).fill(SHADE);
    }
    COLUMNS.forEach(({ label, x, width }, i) => {
      doc.fillColor(
        label === "#" ? MUTED : label === "Due" ? dueColor(domain.daysLeft) : INK
      );
      doc.text(cells[i] ?? "", x, y + PADDING, { width });
    });
    y += rowHeight;
    doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.5).stroke(LINE);
  });
  if (domains.length === 0) {
    doc.font("Helvetica").fontSize(10).fillColor(MUTED);
    doc.text("No domains to show.", LEFT, y + 14, {
      width: WIDTH,
      align: "center",
    });
  }

  drawFooters(doc);
  doc.end();
  return result;
}

export function buildDomainsCsv(domains: ClientDomainWithDays[]): string {
  const rows = [
    ["Client", "Domain Name", "Renewal Date", "Days Left"],
    ...domains.map((domain) => [
      domain.client.companyName,
      domain.domainName,
      domain.renewalDate.toISOString().slice(0, 10),
      domain.daysLeft,
    ]),
  ];
  // The byte order mark makes Excel read accented names correctly
  return (
    "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n"
  );
}
