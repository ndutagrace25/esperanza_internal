import { prisma } from "../lib/prisma.js";
import type { Client, InvoiceStatus, Prisma } from "@prisma/client";
import { signedDocumentsInclude, supersede } from "./signedDocumentService.js";
import { createLog } from "./systemLogService.js";
import {
  cleanText,
  nextDocumentNumber,
  parseDate,
} from "../utils/salesDocuments.js";

export type CreateInvoiceData = {
  saleId?: string;
  invoiceDate?: string;
  dueDate?: string | null;
  description?: string | null;
  notes?: string | null;
};

/** Left out = unchanged, null = cleared */
export type UpdateInvoiceData = { description?: unknown; dueDate?: unknown };

export type InvoiceListOptions = {
  page: number;
  limit: number;
  search?: string | undefined;
  status?: InvoiceStatus | undefined;
  /** true = has a current signed copy; false = issued but still without one */
  signed?: boolean | undefined;
};

const include = {
  client: {
    select: {
      companyName: true,
      contactPerson: true,
      email: true,
      phone: true,
      address: true,
      city: true,
      taxId: true,
    },
  },
  sale: {
    select: {
      id: true,
      saleNumber: true,
      status: true,
      totalAmount: true,
      paidAmount: true,
      installments: {
        where: { status: "PAID" },
        select: { amount: true, paidAt: true },
        orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
      },
      quotation: { select: { id: true, quotationNumber: true } },
    },
  },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
  items: { orderBy: { position: "asc" } },
  signedDocuments: signedDocumentsInclude,
} satisfies Prisma.InvoiceInclude;

type InvoiceRecord = Prisma.InvoiceGetPayload<{ include: typeof include }>;

export type InvoiceWithRelations = Omit<InvoiceRecord, "client">;

function billTo(
  client: Pick<Client, keyof typeof include.client.select>
) {
  return {
    billToName: client.companyName,
    billToContact: client.contactPerson,
    billToEmail: client.email,
    billToPhone: client.phone,
    billToAddress:
      [client.address, client.city].filter(Boolean).join(", ") || null,
    billToTaxId: client.taxId,
  };
}

/**
 * An issued invoice shows the client's details as they are now, so corrections to the
 * client reach it. A void one keeps the details it had when it was voided.
 */
function withBillTo({ client, ...invoice }: InvoiceRecord): InvoiceWithRelations {
  return invoice.status === "VOID" ? invoice : { ...invoice, ...billTo(client) };
}

export async function findAll(options: InvoiceListOptions) {
  const { page, limit, search, status, signed } = options;
  const contains = search && { contains: search, mode: "insensitive" as const };
  const where: Prisma.InvoiceWhereInput = {
    ...(status && { status }),
    ...(signed === true && {
      signedDocuments: { some: { supersededAt: null } },
    }),
    ...(signed === false && {
      status: "ISSUED" as const,
      signedDocuments: { none: { supersededAt: null } },
    }),
    ...(contains && {
      OR: [
        { invoiceNumber: contains },
        { status: "VOID" as const, billToName: contains },
        { status: "ISSUED" as const, client: { companyName: contains } },
        { sale: { saleNumber: contains } },
        { items: { some: { name: contains } } },
      ],
    }),
  };
  const [total, data] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    data: data.map(withBillTo),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function findById(
  id: string
): Promise<InvoiceWithRelations | null> {
  const invoice = await prisma.invoice.findUnique({ where: { id }, include });
  return invoice && withBillTo(invoice);
}

/** Issue an invoice for a sale. A sale has at most one live invoice at a time. */
export async function create(data: CreateInvoiceData, performedBy?: string) {
  const saleId = data.saleId;
  if (!saleId) {
    throw new Error("Choose the sale to invoice");
  }
  const invoiceDate = parseDate(data.invoiceDate, "invoice date") ?? new Date();
  const dueDate = parseDate(data.dueDate, "due date") ?? null;
  if (dueDate && dueDate < invoiceDate) {
    throw new Error("Due date cannot be before the invoice date");
  }

  const created = await prisma.$transaction(async (tx) => {
    // Row lock: two clicks at once must not bill the sale twice
    await tx.$queryRaw`SELECT "id" FROM "sales" WHERE "id" = ${saleId} FOR UPDATE`;
    const sale = await tx.sale.findUnique({
      where: { id: saleId },
      include: {
        client: true,
        items: {
          include: { product: { select: { name: true } } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
        invoices: { where: { status: "ISSUED" } },
        quotation: { include: { items: { orderBy: { position: "asc" } } } },
      },
    });
    if (!sale) {
      throw new Error("Sale not found");
    }
    if (sale.status === "CANCELLED") {
      throw new Error("A cancelled sale cannot be invoiced");
    }
    if (sale.items.length === 0) {
      throw new Error("This sale has no items to invoice");
    }
    const live = sale.invoices[0];
    if (live) {
      throw new Error(
        `This sale already has invoice ${live.invoiceNumber}. Void it first to issue a new one.`
      );
    }

    // Carry over the line details written on the quotation, matched by product
    const quotedLines = [...(sale.quotation?.items ?? [])];
    return tx.invoice.create({
      data: {
        invoiceNumber: await nextDocumentNumber(tx, "INV"),
        saleId,
        clientId: sale.client.id,
        invoiceDate,
        dueDate,
        ...billTo(sale.client),
        description: cleanText(data.description),
        notes: cleanText(data.notes),
        totalAmount: sale.totalAmount,
        createdById: performedBy ?? null,
        items: {
          create: sale.items.map((item, position) => {
            const match = quotedLines.findIndex(
              (q) => q.productId === item.productId
            );
            const quoted =
              match >= 0 ? quotedLines.splice(match, 1)[0] : undefined;
            return {
              name: item.product.name,
              description: quoted?.description ?? null,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              totalPrice: item.totalPrice,
              position,
            };
          }),
        },
      },
      include,
    });
  });
  const invoice = withBillTo(created);
  await createLog({
    action: "CREATE",
    entityType: "Invoice",
    entityId: invoice.id,
    performedBy,
    newData: invoice,
  });
  return invoice;
}

/**
 * Correct the description or due date of an issued invoice. Client details follow the
 * client record; to change amounts, void the invoice and issue a new one.
 */
export async function update(
  id: string,
  data: UpdateInvoiceData,
  performedBy?: string
) {
  const { description: text } = data;
  if (text !== undefined && text !== null && typeof text !== "string") {
    throw new Error("Description must be text");
  }
  const newDescription = text === undefined ? undefined : cleanText(text);
  const newDueDate = parseDate(data.dueDate, "due date");

  const { existing, invoice } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${id} FOR UPDATE`;
    const existing = await tx.invoice.findUnique({ where: { id }, include });
    if (!existing) {
      throw new Error("Invoice not found");
    }
    if (existing.status === "VOID") {
      throw new Error("A void invoice cannot be edited");
    }
    const description =
      newDescription === undefined ? existing.description : newDescription;
    const dueDate = newDueDate === undefined ? existing.dueDate : newDueDate;
    const dueDateChanged = dueDate?.getTime() !== existing.dueDate?.getTime();
    if (description === existing.description && !dueDateChanged) {
      return { existing, invoice: existing };
    }
    // Whole days: an invoice date can carry a time
    const day = (date: Date) => date.toISOString().slice(0, 10);
    if (dueDateChanged && dueDate && day(dueDate) < day(existing.invoiceDate)) {
      throw new Error("Due date cannot be before the invoice date");
    }
    // The client signed the old version, not this one
    await supersede(tx, { invoiceId: id });
    const invoice = await tx.invoice.update({
      where: { id },
      data: { description, dueDate },
      include,
    });
    return { existing, invoice };
  });
  if (invoice !== existing) {
    await createLog({
      action: "UPDATE",
      entityType: "Invoice",
      entityId: id,
      performedBy,
      oldData: withBillTo(existing),
      newData: withBillTo(invoice),
    });
  }
  return withBillTo(invoice);
}

/** Void an invoice raised in error. It keeps its number so the sequence has no gaps. */
export async function voidInvoice(
  id: string,
  reason: unknown,
  performedBy?: string
) {
  const voidReason = cleanText(reason);
  if (!voidReason) {
    throw new Error("A reason is required to void an invoice");
  }
  const current = await prisma.invoice.findUnique({ where: { id }, include });
  if (!current) {
    throw new Error("Invoice not found");
  }
  const { count } = await prisma.invoice.updateMany({
    where: { id, status: "ISSUED" },
    data: {
      ...billTo(current.client),
      status: "VOID",
      voidReason,
      voidedAt: new Date(),
    },
  });
  const invoice = await findById(id);
  if (!invoice) {
    throw new Error("Invoice not found");
  }
  if (count === 0) {
    throw new Error("Invoice is already void");
  }
  await createLog({
    action: "UPDATE",
    entityType: "Invoice",
    entityId: id,
    performedBy,
    newData: invoice,
    metadata: { operation: "VOID" },
  });
  return invoice;
}
