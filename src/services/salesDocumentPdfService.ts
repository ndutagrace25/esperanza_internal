import PDFDocument from "pdfkit";
import { Buffer } from "buffer";
import { COMPANY } from "../config/company.js";
import {
  BOTTOM,
  drawFooters,
  drawLetterhead,
  formatDate,
  formatPaymentDate,
  GREEN,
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
import { drawRichText, parseRichText } from "../utils/richTextPdf.js";
import type { QuotationWithRelations } from "./quotationService.js";
import type { InvoiceWithRelations } from "./invoiceService.js";

const COLUMNS = {
  number: { x: LEFT, width: 28, align: "left" },
  item: { x: LEFT + 28, width: 227, align: "left" },
  quantity: { x: LEFT + 255, width: 50, align: "right" },
  unitPrice: { x: LEFT + 305, width: 90, align: "right" },
  total: { x: LEFT + 395, width: 100, align: "right" },
} as const;
const CELL_PADDING = 8;

const SIGNATURE_LINES = ["Name", "Signature", "Date"];
const SIGNATURE_LINE_GAP = 30;
const SIGNATURE_GUTTER = 35;

type SalesDocument = {
  title: "QUOTATION" | "INVOICE";
  number: string;
  recipientLabel: string;
  recipient: { name: string; lines: Array<string | null> };
  details: Array<[label: string, value: string]>;
  description: string | null;
  items: Array<{
    name: string;
    description: string | null;
    quantity: number;
    unitPrice: unknown;
    totalPrice: unknown;
  }>;
  /** Shown above the highlighted final row */
  subtotals: Array<[label: string, amount: number]>;
  grandTotal: [label: string, amount: number];
  /** Payments received so far, oldest first */
  payments?: Array<{ date: string; amount: unknown }>;
  textSections: Array<{ heading: string; text: string | null }>;
  /** What the client's signature means, e.g. "Accepted by" */
  clientSignatureLabel: string;
  watermark?: string;
};

function money(value: unknown): string {
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function renderPdf(content: SalesDocument): Promise<Buffer> {
  const doc = new PDFDocument({
    ...PAGE_OPTIONS,
    info: { Title: `${content.title} ${content.number}`, Author: COMPANY.name },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  drawLetterhead(doc, content.title, content.number);

  // Recipient (left) and document details (right)
  const blockTop = 190;
  doc.font("Helvetica-Bold").fontSize(8).fillColor(GREEN);
  doc.text(content.recipientLabel.toUpperCase(), LEFT, blockTop, {
    characterSpacing: 0.5,
  });
  doc.fontSize(12).fillColor(INK);
  doc.text(content.recipient.name, LEFT, blockTop + 14, { width: 260 });
  doc.font("Helvetica").fontSize(9.5).fillColor(MUTED);
  for (const line of content.recipient.lines) {
    if (line) doc.text(line, LEFT, doc.y + 2, { width: 260 });
  }
  const recipientBottom = doc.y;

  let detailY = blockTop;
  for (const [label, value] of content.details) {
    doc.font("Helvetica").fontSize(9.5).fillColor(MUTED);
    doc.text(label, LEFT + 290, detailY, { width: 90 });
    doc.font("Helvetica-Bold").fillColor(INK);
    doc.text(value, LEFT + 380, detailY, { width: WIDTH - 380, align: "right" });
    detailY = doc.y + 5;
  }
  let y = Math.max(recipientBottom, detailY) + 20;

  /** Heading plus plain or formatted text, flowing onto further pages as needed. */
  const textSection = (heading: string, text: string | null): void => {
    if (!text) return;
    if (y + 40 > BOTTOM) {
      doc.addPage();
      y = TOP;
    }
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GREEN);
    doc.text(heading.toUpperCase(), LEFT, y, { characterSpacing: 0.5 });
    const richText = parseRichText(text);
    if (richText) {
      y = drawRichText(doc, richText, {
        x: LEFT,
        y: doc.y + 4,
        width: WIDTH,
        color: INK,
        bottom: BOTTOM,
        newPage: () => {
          doc.addPage();
          return TOP;
        },
      });
      y += 14;
      return;
    }
    doc.font("Helvetica").fontSize(9.5).fillColor(INK);
    doc.text(text.replace(/\r\n/g, "\n"), LEFT, doc.y + 4, {
      width: WIDTH,
      lineGap: 2,
    });
    y = doc.y + 18;
  };

  textSection("Description", content.description);

  // Items
  const tableHeader = (): void => {
    doc.rect(LEFT, y, WIDTH, 24).fill(INK);
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#ffffff");
    const labels = {
      number: "#",
      item: "Item",
      quantity: "Qty",
      unitPrice: "Unit Price (KES)",
      total: "Amount (KES)",
    };
    for (const key of Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>) {
      cell(labels[key], key, y + 8);
    }
    y += 24;
  };
  const cell = (
    text: string,
    column: keyof typeof COLUMNS,
    top: number
  ): void => {
    const { x, width, align } = COLUMNS[column];
    const inset = column === "number" || column === "total" ? CELL_PADDING : 0;
    doc.text(text, column === "number" ? x + inset : x, top, {
      width: width - inset,
      align,
    });
  };

  if (y + 60 > BOTTOM) {
    doc.addPage();
    y = TOP;
  }
  tableHeader();
  content.items.forEach((item, index) => {
    const textWidth = COLUMNS.item.width;
    doc.font("Helvetica-Bold").fontSize(9.5);
    const nameHeight = doc.heightOfString(item.name, { width: textWidth });
    doc.font("Helvetica").fontSize(8.5);
    const descriptionHeight = item.description
      ? doc.heightOfString(item.description, { width: textWidth }) + 2
      : 0;
    const rowHeight = nameHeight + descriptionHeight + CELL_PADDING * 2;
    if (y + rowHeight > BOTTOM) {
      doc.addPage();
      y = TOP;
      tableHeader();
    }
    if (index % 2 === 1) doc.rect(LEFT, y + 0.5, WIDTH, rowHeight - 0.5).fill(SHADE);
    const textY = y + CELL_PADDING;
    doc.font("Helvetica").fontSize(9.5).fillColor(MUTED);
    cell(String(index + 1), "number", textY);
    doc.fillColor(INK);
    cell(item.quantity.toLocaleString("en-US"), "quantity", textY);
    cell(money(item.unitPrice), "unitPrice", textY);
    cell(money(item.totalPrice), "total", textY);
    doc.font("Helvetica-Bold");
    cell(item.name, "item", textY);
    if (item.description) {
      doc.font("Helvetica").fontSize(8.5).fillColor(MUTED);
      cell(item.description, "item", textY + nameHeight + 2);
    }
    y += rowHeight;
    doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.5).stroke(LINE);
  });

  // Totals, kept together on one page
  y += 12;
  if (y + content.subtotals.length * 18 + 30 > BOTTOM) {
    doc.addPage();
    y = TOP;
  }
  const totalsX = LEFT + 255;
  const totalsWidth = RIGHT - totalsX;
  doc.fontSize(9.5);
  for (const [label, amount] of content.subtotals) {
    doc.font("Helvetica").fillColor(MUTED);
    doc.text(label, totalsX + 10, y, { lineBreak: false });
    doc.fillColor(INK);
    doc.text(`KES ${money(amount)}`, totalsX, y, {
      width: totalsWidth - CELL_PADDING,
      align: "right",
    });
    y += 18;
  }
  const [totalLabel, totalAmount] = content.grandTotal;
  doc.rect(totalsX, y, totalsWidth, 28).fill(GREEN);
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#ffffff");
  doc.text(totalLabel, totalsX + 10, y + 9, { lineBreak: false });
  doc.text(`KES ${money(totalAmount)}`, totalsX, y + 9, {
    width: totalsWidth - CELL_PADDING,
    align: "right",
  });
  y += 52;

  // Payment breakdown: the heading stays with its first row
  const PAYMENT_ROW = 22;
  const paymentHeader = (heading: string): void => {
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GREEN);
    doc.text(heading, LEFT, y, { characterSpacing: 0.5 });
    y += 16;
    doc.rect(LEFT, y, WIDTH, PAYMENT_ROW).fill(SHADE);
    doc.font("Helvetica-Bold").fontSize(9).fillColor(INK);
    cell("#", "number", y + 7);
    cell("Date paid", "item", y + 7);
    cell("Amount paid (KES)", "total", y + 7);
    y += PAYMENT_ROW;
  };
  const payments = content.payments ?? [];
  payments.forEach((payment, index) => {
    if (index === 0) {
      if (y + 16 + PAYMENT_ROW * 2 > BOTTOM) {
        doc.addPage();
        y = TOP;
      }
      paymentHeader("PAYMENT BREAKDOWN");
    } else if (y + PAYMENT_ROW > BOTTOM) {
      doc.addPage();
      y = TOP;
      paymentHeader("PAYMENT BREAKDOWN (CONTINUED)");
    }
    doc.font("Helvetica").fontSize(9.5).fillColor(MUTED);
    cell(String(index + 1), "number", y + 7);
    doc.fillColor(INK);
    cell(payment.date, "item", y + 7);
    cell(money(payment.amount), "total", y + 7);
    y += PAYMENT_ROW;
    doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(0.5).stroke(LINE);
  });
  if (payments.length > 0) y += 20;

  for (const { heading, text } of content.textSections) {
    textSection(heading, text);
  }

  // Signatures: side by side and never split. At the bottom of a one-page document;
  // on later pages straight after the content, so they are not left below a blank page
  const signatureWidth = (WIDTH - SIGNATURE_GUTTER) / 2;
  const signers = [
    { label: "For and on behalf of", name: COMPANY.name },
    { label: content.clientSignatureLabel, name: content.recipient.name },
  ];
  doc.font("Helvetica-Bold").fontSize(10);
  const signerNameHeight = Math.max(
    ...signers.map(({ name }) =>
      doc.heightOfString(name, { width: signatureWidth })
    )
  );
  const signaturesHeight =
    14 + signerNameHeight + SIGNATURE_LINES.length * SIGNATURE_LINE_GAP + 4;
  if (y + signaturesHeight > BOTTOM) {
    doc.addPage();
    y = TOP;
  }
  const isOnePage = doc.bufferedPageRange().count === 1;
  const signaturesTop = isOnePage ? BOTTOM - signaturesHeight : y;
  signers.forEach(({ label, name }, index) => {
    const x = LEFT + index * (signatureWidth + SIGNATURE_GUTTER);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(GREEN);
    doc.text(label.toUpperCase(), x, signaturesTop, { characterSpacing: 0.5 });
    doc.fontSize(10).fillColor(INK);
    doc.text(name, x, signaturesTop + 14, { width: signatureWidth });
    SIGNATURE_LINES.forEach((line, row) => {
      const lineY =
        signaturesTop + 14 + signerNameHeight + (row + 1) * SIGNATURE_LINE_GAP;
      doc.font("Helvetica").fontSize(9).fillColor(MUTED);
      doc.text(`${line}:`, x, lineY - 9, { lineBreak: false });
      doc
        .moveTo(x + 52, lineY)
        .lineTo(x + signatureWidth, lineY)
        .lineWidth(0.7)
        .stroke(MUTED);
    });
  });

  drawFooters(doc, content.watermark);
  doc.end();
  return result;
}

export function generateQuotationPdf(
  quotation: QuotationWithRelations
): Promise<Buffer> {
  // After conversion the client record is the one kept up to date
  const recipient = quotation.client ?? quotation.potentialClient;
  const total = Number(quotation.totalAmount);
  return renderPdf({
    title: "QUOTATION",
    number: quotation.quotationNumber,
    recipientLabel: "Prepared for",
    recipient: {
      name: recipient?.companyName ?? "",
      lines: [
        recipient?.contactPerson ?? null,
        [recipient?.address, recipient?.city].filter(Boolean).join(", "),
        recipient?.phone ?? null,
        recipient?.email ?? null,
        recipient?.taxId ? `PIN: ${recipient.taxId}` : null,
      ],
    },
    details: [
      ["Date", formatDate(quotation.quotationDate)],
      ...(quotation.validUntil
        ? [["Valid until", formatDate(quotation.validUntil)] as [string, string]]
        : []),
      ...(quotation.createdBy
        ? [
            [
              "Prepared by",
              `${quotation.createdBy.firstName} ${quotation.createdBy.lastName}`,
            ] as [string, string],
          ]
        : []),
    ],
    description: quotation.description,
    items: quotation.items.map((item) => ({ ...item, name: item.product.name })),
    subtotals: [],
    grandTotal: ["Total", total],
    textSections: [{ heading: "Terms and conditions", text: quotation.terms }],
    clientSignatureLabel: "Accepted by",
  });
}

export function generateInvoicePdf(
  invoice: InvoiceWithRelations
): Promise<Buffer> {
  const total = Number(invoice.totalAmount);
  const paid = Number(invoice.sale.paidAmount);
  return renderPdf({
    title: "INVOICE",
    number: invoice.invoiceNumber,
    recipientLabel: "Bill to",
    recipient: {
      name: invoice.billToName,
      lines: [
        invoice.billToContact,
        invoice.billToAddress,
        invoice.billToPhone,
        invoice.billToEmail,
        invoice.billToTaxId ? `PIN: ${invoice.billToTaxId}` : null,
      ],
    },
    details: [
      ["Invoice date", formatDate(invoice.invoiceDate)],
      ...(invoice.dueDate
        ? [["Due date", formatDate(invoice.dueDate)] as [string, string]]
        : []),
      ["Sale ref", invoice.sale.saleNumber],
      ...(invoice.sale.quotation
        ? [
            ["Quotation ref", invoice.sale.quotation.quotationNumber] as [
              string,
              string,
            ],
          ]
        : []),
    ],
    description: invoice.description,
    items: invoice.items,
    subtotals: [
      ["Total", total],
      ["Paid", paid],
    ],
    grandTotal: ["Balance due", Math.max(0, total - paid)],
    payments: invoice.sale.installments.map(({ amount, paidAt }) => ({
      date: formatPaymentDate(paidAt),
      amount,
    })),
    textSections: [{ heading: "Payment details and notes", text: invoice.notes }],
    clientSignatureLabel: "Received by",
    ...(invoice.status === "VOID" && { watermark: "VOID" }),
  });
}
