import { Buffer } from "buffer";
import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import {
  createTemporaryUrl,
  deleteFile,
  uploadFile,
} from "./storageService.js";
import { createLog } from "./systemLogService.js";

/**
 * Signed copies of quotations and invoices. The newest one counts; a copy is superseded,
 * not deleted, when it is replaced or when the document it was signed for is edited.
 */

const LINK_SECONDS = 5 * 60;

/** For including signed copies with a quotation or invoice, newest first */
export const signedDocumentsInclude = {
  select: { id: true, createdAt: true, supersededAt: true },
  orderBy: { createdAt: "desc" },
} satisfies Prisma.Quotation$signedDocumentsArgs;

/** The type comes from the content: names and headers can say anything. */
function detectType(
  file: Buffer
): { contentType: string; extension: string } | null {
  if (file.subarray(0, 1024).includes("%PDF-")) {
    return { contentType: "application/pdf", extension: "pdf" };
  }
  if (file.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return { contentType: "image/jpeg", extension: "jpg" };
  }
  if (
    file
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { contentType: "image/png", extension: "png" };
  }
  return null;
}

/** Store the file, then record it; the file is removed again if recording fails. */
async function store(
  file: unknown,
  folder: string,
  record: (
    tx: Prisma.TransactionClient,
    data: { storagePath: string; contentType: string }
  ) => Promise<{ id: string }>,
  performedBy?: string
): Promise<{ id: string }> {
  if (!Buffer.isBuffer(file) || file.length === 0) {
    throw new Error("Choose the signed file to upload");
  }
  const type = detectType(file);
  if (!type) {
    throw new Error("The file must be a PDF, JPG or PNG");
  }
  const storagePath = `${folder}/${randomUUID()}.${type.extension}`;
  await uploadFile(storagePath, file, type.contentType);
  try {
    const document = await prisma.$transaction((tx) =>
      record(tx, { storagePath, contentType: type.contentType })
    );
    await createLog({
      action: "CREATE",
      entityType: "SignedDocument",
      entityId: document.id,
      performedBy,
      newData: document,
    });
    return { id: document.id };
  } catch (error) {
    const saved = await prisma.signedDocument
      .findUnique({ where: { storagePath } })
      .catch(() => true);
    if (!saved) await deleteFile(storagePath).catch(() => undefined);
    throw error;
  }
}

/** A signed quotation is the client's yes, so uploading it also accepts the quotation. */
export async function uploadForQuotation(
  id: string,
  file: unknown,
  performedBy?: string
) {
  const quotation = await prisma.quotation.findUnique({ where: { id } });
  if (!quotation) {
    throw new Error("Quotation not found");
  }
  return store(
    file,
    `quotations/${quotation.quotationNumber}`,
    async (tx, data) => {
      // Same lock as edits, so a signature is never attached to a changed version
      await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.quotation.findUniqueOrThrow({ where: { id } });
      if (current.updatedAt.getTime() !== quotation.updatedAt.getTime()) {
        throw new Error(
          "This quotation was changed during the upload. Check it and try again."
        );
      }
      if (current.status !== "ACCEPTED") {
        await tx.quotation.update({
          where: { id },
          data: { status: "ACCEPTED" },
        });
      }
      await supersede(tx, { quotationId: id });
      return tx.signedDocument.create({
        data: { ...data, quotationId: id, uploadedById: performedBy ?? null },
      });
    },
    performedBy
  );
}

export async function uploadForInvoice(
  id: string,
  file: unknown,
  performedBy?: string
) {
  const invoice = await prisma.invoice.findUnique({ where: { id } });
  if (!invoice) {
    throw new Error("Invoice not found");
  }
  return store(
    file,
    `invoices/${invoice.invoiceNumber}`,
    async (tx, data) => {
      await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.invoice.findUniqueOrThrow({ where: { id } });
      if (current.status === "VOID") {
        throw new Error("A void invoice cannot have a signed copy added");
      }
      if (current.updatedAt.getTime() !== invoice.updatedAt.getTime()) {
        throw new Error(
          "This invoice was changed during the upload. Check it and try again."
        );
      }
      await supersede(tx, { invoiceId: id });
      return tx.signedDocument.create({
        data: { ...data, invoiceId: id, uploadedById: performedBy ?? null },
      });
    },
    performedBy
  );
}

/** Mark the current signed copy as an earlier version. */
export async function supersede(
  tx: Prisma.TransactionClient,
  where: { quotationId: string } | { invoiceId: string }
): Promise<void> {
  await tx.signedDocument.updateMany({
    where: { ...where, supersededAt: null },
    data: { supersededAt: new Date() },
  });
}

export async function getUrl(id: string): Promise<{ url: string }> {
  const document = await prisma.signedDocument.findUnique({ where: { id } });
  if (!document) {
    throw new Error("Signed copy not found");
  }
  return { url: await createTemporaryUrl(document.storagePath, LINK_SECONDS) };
}
