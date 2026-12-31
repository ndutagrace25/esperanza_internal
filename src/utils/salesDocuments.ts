import { Prisma } from "@prisma/client";

/** Largest value the DECIMAL(10,2) money columns can hold. */
const MAX_AMOUNT = new Prisma.Decimal("99999999.99");

/**
 * Postgres advisory lock keys held while assigning a document number, so documents
 * saved at the same time are numbered one after another instead of clashing.
 */
const DOCUMENT_NUMBER_LOCK_KEYS = { QUO: 7243002, INV: 7243003 } as const;

/** Next number in the format PREFIX-YYYY-NNN. Must run inside a transaction. */
export async function nextDocumentNumber(
  tx: Prisma.TransactionClient,
  type: "QUO" | "INV"
): Promise<string> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${DOCUMENT_NUMBER_LOCK_KEYS[type]})`;
  const prefix = `${type}-${new Date().getFullYear()}-`;
  const numbers =
    type === "QUO"
      ? (
          await tx.quotation.findMany({
            where: { quotationNumber: { startsWith: prefix } },
            select: { quotationNumber: true },
          })
        ).map((q) => q.quotationNumber)
      : (
          await tx.invoice.findMany({
            where: { invoiceNumber: { startsWith: prefix } },
            select: { invoiceNumber: true },
          })
        ).map((i) => i.invoiceNumber);
  const highest = numbers.reduce(
    (max, n) => Math.max(max, parseInt(n.slice(prefix.length), 10) || 0),
    0
  );
  return `${prefix}${String(highest + 1).padStart(3, "0")}`;
}

/** Trimmed text, or null when empty. */
export function cleanText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** undefined = not provided, null = cleared. */
export function parseDate(
  value: unknown,
  label: string
): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const date = new Date(value as string);
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid ${label}`);
  }
  return date;
}

export type LineItemInput = {
  productId: string;
  description?: string | null;
  quantity: number | string;
  unitPrice: number | string;
};

/** Validate line items and work out line totals and the grand total. */
export function buildLineItems(items: LineItemInput[] | undefined) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("At least one item is required");
  }
  const lines = items.map((item, index) => {
    const label = `Item ${index + 1}`;
    if (!item.productId) {
      throw new Error(`${label}: product is required`);
    }
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error(`${label}: quantity must be a whole number of at least 1`);
    }
    let unitPrice: Prisma.Decimal;
    try {
      unitPrice = new Prisma.Decimal(item.unitPrice).toDecimalPlaces(2);
    } catch {
      throw new Error(`${label}: unit price must be a valid number`);
    }
    if (!unitPrice.isFinite() || unitPrice.lte(0)) {
      throw new Error(`${label}: unit price must be greater than 0`);
    }
    return {
      productId: item.productId,
      description: cleanText(item.description),
      quantity,
      unitPrice,
      totalPrice: unitPrice.mul(quantity),
      position: index,
    };
  });
  const totalAmount = lines.reduce(
    (sum, line) => sum.add(line.totalPrice),
    new Prisma.Decimal(0)
  );
  if (totalAmount.gt(MAX_AMOUNT)) {
    throw new Error("Total amount is too large");
  }
  return { lines, totalAmount };
}
