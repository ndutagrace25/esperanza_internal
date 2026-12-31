import { prisma } from "../lib/prisma.js";
import type { Client, Prisma, QuotationStatus } from "@prisma/client";
import { createLog } from "./systemLogService.js";
import { generateSaleNumber } from "./saleService.js";
import { signedDocumentsInclude, supersede } from "./signedDocumentService.js";
import {
  convertInTransaction,
  logConversion,
} from "./potentialClientService.js";
import {
  buildLineItems,
  cleanText,
  nextDocumentNumber,
  parseDate,
  type LineItemInput,
} from "../utils/salesDocuments.js";

export type QuotationData = {
  potentialClientId?: string | null;
  clientId?: string | null;
  quotationDate?: string;
  validUntil?: string | null;
  description?: string | null;
  terms?: string | null;
  items?: LineItemInput[];
};

export type QuotationListOptions = {
  page: number;
  limit: number;
  search?: string | undefined;
  status?: QuotationStatus | undefined;
  /** true = has a current signed copy; false = accepted but still without one */
  signed?: boolean | undefined;
};

const recipientSelect = {
  id: true,
  companyName: true,
  contactPerson: true,
  email: true,
  phone: true,
  address: true,
  city: true,
  taxId: true,
} as const;

const include = {
  potentialClient: { select: { ...recipientSelect, status: true } },
  client: { select: recipientSelect },
  sale: {
    select: {
      id: true,
      saleNumber: true,
      status: true,
      invoices: {
        where: { status: "ISSUED" },
        select: { id: true, invoiceNumber: true },
      },
    },
  },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
  items: {
    include: { product: { select: { id: true, name: true, unit: true } } },
    orderBy: { position: "asc" },
  },
  signedDocuments: signedDocumentsInclude,
} satisfies Prisma.QuotationInclude;

export type QuotationWithRelations = Prisma.QuotationGetPayload<{
  include: typeof include;
}>;

/** Who the quotation is for: exactly one of a potential client or an existing client. */
async function resolveRecipient(
  data: QuotationData
): Promise<{ potentialClientId: string | null; clientId: string | null }> {
  if (data.potentialClientId) {
    const lead = await prisma.potentialClient.findUnique({
      where: { id: data.potentialClientId },
    });
    if (!lead) throw new Error("Potential client not found");
    if (lead.status === "ARCHIVED") {
      throw new Error("This potential client is archived. Restore them first.");
    }
    // Already converted: the quotation belongs to the real client too
    return { potentialClientId: lead.id, clientId: lead.convertedClientId };
  }
  if (data.clientId) {
    const client = await prisma.client.findUnique({
      where: { id: data.clientId },
    });
    if (!client || client.status === "archived") {
      throw new Error("Client not found");
    }
    return { potentialClientId: null, clientId: client.id };
  }
  throw new Error("Choose who the quotation is for");
}

async function assertProductsExist(productIds: string[]): Promise<void> {
  const unique = [...new Set(productIds)];
  const found = await prisma.product.count({ where: { id: { in: unique } } });
  if (found !== unique.length) {
    throw new Error("One of the selected products no longer exists");
  }
}

function assertValidity(quotationDate: Date, validUntil: Date | null): void {
  if (validUntil && validUntil < quotationDate) {
    throw new Error("Valid until cannot be before the quotation date");
  }
}

/** Lock the quotation so edits, status changes and conversion cannot overlap. */
async function lockOpenQuotation(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "quotations" WHERE "id" = ${id} FOR UPDATE`;
  const quotation = await tx.quotation.findUnique({ where: { id }, include });
  if (!quotation) {
    throw new Error("Quotation not found");
  }
  if (quotation.saleId) {
    throw new Error(
      `This quotation was already converted to sale ${quotation.sale?.saleNumber ?? ""}`.trim()
    );
  }
  return quotation;
}

export async function findAll(options: QuotationListOptions) {
  const { page, limit, search, status, signed } = options;
  const contains = search && { contains: search, mode: "insensitive" as const };
  const where: Prisma.QuotationWhereInput = {
    ...(status && { status }),
    ...(signed === true && {
      signedDocuments: { some: { supersededAt: null } },
    }),
    ...(signed === false && {
      status: "ACCEPTED" as const,
      signedDocuments: { none: { supersededAt: null } },
    }),
    ...(contains && {
      OR: [
        { quotationNumber: contains },
        { potentialClient: { companyName: contains } },
        { client: { companyName: contains } },
        { items: { some: { product: { name: contains } } } },
      ],
    }),
  };
  const [total, data] = await Promise.all([
    prisma.quotation.count({ where }),
    prisma.quotation.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    data,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function findById(
  id: string
): Promise<QuotationWithRelations | null> {
  return prisma.quotation.findUnique({ where: { id }, include });
}

/** Terms from recent quotations, newest first and without repeats, for reuse. */
export async function findPreviousTerms() {
  const quotations = await prisma.quotation.findMany({
    where: { terms: { not: null } },
    select: {
      id: true,
      quotationNumber: true,
      quotationDate: true,
      terms: true,
      potentialClient: { select: { companyName: true } },
      client: { select: { companyName: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const seen = new Set<string>();
  const result = [];
  for (const { client, potentialClient, terms, ...quotation } of quotations) {
    if (!terms || seen.has(terms)) continue;
    seen.add(terms);
    result.push({
      ...quotation,
      terms,
      companyName: (client ?? potentialClient)?.companyName ?? "",
    });
    if (result.length === 20) break;
  }
  return result;
}

export async function create(data: QuotationData, performedBy?: string) {
  const recipient = await resolveRecipient(data);
  const { lines, totalAmount } = buildLineItems(data.items);
  await assertProductsExist(lines.map((l) => l.productId));
  const quotationDate =
    parseDate(data.quotationDate, "quotation date") ?? new Date();
  const validUntil = parseDate(data.validUntil, "valid until date") ?? null;
  assertValidity(quotationDate, validUntil);

  const quotation = await prisma.$transaction(async (tx) => {
    const quotationNumber = await nextDocumentNumber(tx, "QUO");
    return tx.quotation.create({
      data: {
        ...recipient,
        quotationNumber,
        quotationDate,
        validUntil,
        description: cleanText(data.description),
        terms: cleanText(data.terms),
        totalAmount,
        createdById: performedBy ?? null,
        items: { create: lines },
      },
      include,
    });
  });
  await createLog({
    action: "CREATE",
    entityType: "Quotation",
    entityId: quotation.id,
    performedBy,
    newData: quotation,
  });
  return quotation;
}

/**
 * Edit a quotation. Items, when sent, replace the existing ones. Editing one the client
 * already answered puts it back to draft: the new version has to be accepted again.
 */
export async function update(
  id: string,
  data: QuotationData,
  performedBy?: string
) {
  const recipient =
    data.potentialClientId || data.clientId
      ? await resolveRecipient(data)
      : undefined;
  const built = data.items ? buildLineItems(data.items) : undefined;
  if (built) await assertProductsExist(built.lines.map((l) => l.productId));
  const newDate = parseDate(data.quotationDate, "quotation date");
  const newValidUntil = parseDate(data.validUntil, "valid until date");

  const { existing, quotation } = await prisma.$transaction(async (tx) => {
    const existing = await lockOpenQuotation(tx, id);
    const quotationDate = newDate ?? existing.quotationDate;
    const validUntil =
      newValidUntil === undefined ? existing.validUntil : newValidUntil;
    assertValidity(quotationDate, validUntil);
    const answered =
      existing.status === "ACCEPTED" || existing.status === "DECLINED";

    // The client signed the old version, not this one
    await supersede(tx, { quotationId: id });
    const quotation = await tx.quotation.update({
      where: { id },
      data: {
        ...recipient,
        quotationDate,
        validUntil,
        ...(data.description !== undefined && {
          description: cleanText(data.description),
        }),
        ...(data.terms !== undefined && { terms: cleanText(data.terms) }),
        ...(answered && { status: "DRAFT" as const }),
        ...(built && {
          totalAmount: built.totalAmount,
          items: { deleteMany: {}, create: built.lines },
        }),
      },
      include,
    });
    return { existing, quotation };
  });
  await createLog({
    action: "UPDATE",
    entityType: "Quotation",
    entityId: id,
    performedBy,
    oldData: existing,
    newData: quotation,
  });
  return quotation;
}

export async function setStatus(
  id: string,
  status: QuotationStatus,
  performedBy?: string
) {
  const { existing, quotation } = await prisma.$transaction(async (tx) => {
    const existing = await lockOpenQuotation(tx, id);
    const quotation = await tx.quotation.update({
      where: { id },
      data: { status },
      include,
    });
    return { existing, quotation };
  });
  await createLog({
    action: "UPDATE",
    entityType: "Quotation",
    entityId: id,
    performedBy,
    oldData: { status: existing.status },
    newData: { status },
  });
  return quotation;
}

/** Only drafts can be deleted; anything the client has seen is kept. */
export async function remove(id: string, performedBy?: string): Promise<void> {
  const existing = await prisma.$transaction(async (tx) => {
    const quotation = await lockOpenQuotation(tx, id);
    if (quotation.status !== "DRAFT") {
      throw new Error("Only draft quotations can be deleted");
    }
    if (quotation.signedDocuments.length > 0) {
      throw new Error(
        "This quotation has a signed copy, so it cannot be deleted. Mark it as declined instead."
      );
    }
    await tx.quotation.delete({ where: { id } });
    return quotation;
  });
  await createLog({
    action: "DELETE",
    entityType: "Quotation",
    entityId: id,
    performedBy,
    oldData: existing,
  });
}

/**
 * Turn an accepted quotation into a PENDING sale. A sale needs a real client, so a
 * potential client who has not been converted yet is converted in the same transaction.
 */
export async function convertToSale(id: string, performedBy?: string) {
  const result = await prisma.$transaction(async (tx) => {
    const quotation = await lockOpenQuotation(tx, id);
    if (quotation.status !== "ACCEPTED") {
      throw new Error(
        "Only accepted quotations can be converted. Mark it as accepted first."
      );
    }

    let clientId = quotation.clientId;
    let newClient: Client | null = null;
    if (!clientId) {
      if (!quotation.potentialClientId) {
        throw new Error("This quotation has no client");
      }
      newClient = await convertInTransaction(tx, quotation.potentialClientId);
      clientId = newClient.id;
    }

    const sale = await tx.sale.create({
      data: {
        saleNumber: await generateSaleNumber(tx),
        client: { connect: { id: clientId } },
        status: "PENDING",
        totalAmount: quotation.totalAmount,
        notes: `From quotation ${quotation.quotationNumber}`,
        items: {
          create: quotation.items.map((item) => ({
            product: { connect: { id: item.productId } },
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            totalPrice: item.totalPrice,
          })),
        },
        quotation: { connect: { id } },
      },
      include: { items: true },
    });
    return { sale, newClient, potentialClientId: quotation.potentialClientId };
  });

  if (result.newClient && result.potentialClientId) {
    await logConversion(result.potentialClientId, result.newClient, performedBy);
  }
  await createLog({
    action: "CREATE",
    entityType: "Sale",
    entityId: result.sale.id,
    performedBy,
    newData: result.sale,
    metadata: { quotationId: id },
  });
  return { sale: result.sale, clientCreated: result.newClient !== null };
}
