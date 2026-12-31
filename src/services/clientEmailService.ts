import nodemailer from "nodemailer";
import { COMPANY } from "../config/company.js";
import { env } from "../config/env.js";
import { cleanText } from "../utils/salesDocuments.js";
import { createLog } from "./systemLogService.js";
import * as invoiceService from "./invoiceService.js";
import * as quotationService from "./quotationService.js";
import {
  generateInvoicePdf,
  generateQuotationPdf,
} from "./salesDocumentPdfService.js";

/** Emails quotations and invoices to clients, PDF attached, from the company mailbox. */

export type ClientEmailData = {
  to?: unknown;
  cc?: unknown;
  bcc?: unknown;
  message?: unknown;
};

const MAX_MESSAGE_LENGTH = 5000;
const MAX_RECIPIENTS = 20;

const transporter = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: env.SMTP_SECURE,
  auth: { user: env.CLIENT_SMTP_USER, pass: env.CLIENT_SMTP_PASS },
  connectionTimeout: 15000,
  greetingTimeout: 15000,
  socketTimeout: 30000,
});

type Recipients = { to: string[]; cc: string[]; bcc: string[] };

/** Addresses separated by commas, semicolons, spaces or new lines */
function parseAddresses(value: unknown): string[] {
  const addresses = (cleanText(value) ?? "").split(/[\s,;]+/).filter(Boolean);
  for (const address of addresses) {
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address)) {
      throw new Error(`"${address}" is not a valid email address`);
    }
  }
  return addresses;
}

function parseEmail(data: ClientEmailData): {
  recipients: Recipients;
  message: string;
} {
  // Nobody gets it twice: To wins over Cc, and Cc over Bcc
  const seen = new Set<string>();
  const unique = (addresses: string[]): string[] =>
    addresses.filter((address) => {
      const key = address.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const recipients = {
    to: unique(parseAddresses(data.to)),
    cc: unique(parseAddresses(data.cc)),
    bcc: unique(parseAddresses(data.bcc)),
  };
  if (recipients.to.length === 0) {
    throw new Error("Enter the client's email address");
  }
  if (seen.size > MAX_RECIPIENTS) {
    throw new Error(`You can send to at most ${MAX_RECIPIENTS} addresses`);
  }
  const message = cleanText(data.message);
  if (!message) {
    throw new Error("Enter a message");
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new Error("The message is too long");
  }
  return { recipients, message };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Returns the addresses the mail server refused while accepting others. */
async function sendDocument(options: {
  recipients: Recipients;
  message: string;
  kind: "Quotation" | "Invoice";
  number: string;
  pdf: Buffer;
}): Promise<string[]> {
  const { recipients, message, kind, number, pdf } = options;
  if (!env.CLIENT_SMTP_USER || !env.CLIENT_SMTP_PASS) {
    throw new Error(
      "Client email is not set up: set CLIENT_SMTP_USER and CLIENT_SMTP_PASS in .env"
    );
  }
  const contact = `${COMPANY.phone}  |  ${COMPANY.email}`;
  try {
    const info = await transporter.sendMail({
      from: { name: env.CLIENT_FROM_NAME, address: env.CLIENT_SMTP_USER },
      ...recipients,
      subject: `${kind} ${number} from ${COMPANY.name}`,
      text: `${message}\n\n--\n${COMPANY.name}\n${contact}`,
      html: `
        <div style="font-family: Arial, sans-serif; font-size: 15px; line-height: 1.6; color: #111827; max-width: 600px;">
          <div style="border-top: 4px solid #009a17; padding-top: 20px; white-space: pre-line;">${escapeHtml(message)}</div>
          <div style="margin-top: 28px; padding-top: 12px; border-top: 1px solid #e5e7eb; font-size: 13px; color: #6b7280;">
            <strong style="color: #111827;">${escapeHtml(COMPANY.name)}</strong><br>${escapeHtml(contact)}
          </div>
        </div>`,
      attachments: [
        {
          filename: `${number}.pdf`,
          content: pdf,
          contentType: "application/pdf",
        },
      ],
    });
    return info.rejected.map((address) =>
      typeof address === "string" ? address : address.address
    );
  } catch (error) {
    console.error(`Error emailing ${number}:`, error);
    throw new Error(
      "The email could not be sent. Check the addresses and try again."
    );
  }
}

/** Email a quotation. A draft becomes SENT, but only once the email has gone. */
export async function emailQuotation(
  id: string,
  data: ClientEmailData,
  performedBy?: string
) {
  const { recipients, message } = parseEmail(data);
  const quotation = await quotationService.findById(id);
  if (!quotation) {
    throw new Error("Quotation not found");
  }
  const rejected = await sendDocument({
    recipients,
    message,
    kind: "Quotation",
    number: quotation.quotationNumber,
    pdf: await generateQuotationPdf(quotation),
  });
  await createLog({
    action: "OTHER",
    entityType: "Quotation",
    entityId: id,
    performedBy,
    metadata: { operation: "EMAIL", ...recipients, rejected },
  });
  if (quotation.status === "DRAFT") {
    await quotationService.setStatus(id, "SENT", performedBy);
  }
  return { rejected };
}

export async function emailInvoice(
  id: string,
  data: ClientEmailData,
  performedBy?: string
) {
  const { recipients, message } = parseEmail(data);
  const invoice = await invoiceService.findById(id);
  if (!invoice) {
    throw new Error("Invoice not found");
  }
  if (invoice.status === "VOID") {
    throw new Error("A void invoice cannot be emailed");
  }
  const rejected = await sendDocument({
    recipients,
    message,
    kind: "Invoice",
    number: invoice.invoiceNumber,
    pdf: await generateInvoicePdf(invoice),
  });
  await createLog({
    action: "OTHER",
    entityType: "Invoice",
    entityId: id,
    performedBy,
    metadata: { operation: "EMAIL", ...recipients, rejected },
  });
  return { rejected };
}
