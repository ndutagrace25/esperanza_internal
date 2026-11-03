import { prisma } from "../lib/prisma.js";
import { Prisma, type ChequeLeaf, type ChequeLeafStatus } from "@prisma/client";
import { createLog } from "./systemLogService.js";

export type CreateChequeLeafData = {
  payee: string;
  amount: number | string;
  description?: string | null;
  chequeDate?: string | Date | null;
  /**
   * Record a leaf that was spoiled or voided before it was ever issued.
   * A cancelled leaf may have an amount of 0.
   */
  status?: ChequeLeafStatus;
  cancelledReason?: string | null;
};

export type UpdateChequeLeafData = Omit<
  Partial<CreateChequeLeafData>,
  "status" | "cancelledReason"
>;

export type ChequeLeafListOptions = {
  page?: number;
  limit?: number;
  search?: string;
  status?: ChequeLeafStatus;
};

export type PaginatedResult<T> = {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

const recordedBySelect = {
  id: true,
  firstName: true,
  lastName: true,
} as const;

/**
 * Postgres advisory lock key held while assigning a cheque number, so cheques
 * saved at the same time are numbered one after another instead of clashing.
 */
const CHEQUE_NUMBER_LOCK_KEY = 7243001;

/** Issued cheques need an amount above 0; cancelled leaves may be 0. */
function parseAmount(
  value: number | string | undefined,
  { allowZero = false }: { allowZero?: boolean } = {}
): Prisma.Decimal {
  let amount: Prisma.Decimal;
  try {
    amount = new Prisma.Decimal(
      typeof value === "string" ? value.trim() || "NaN" : value ?? NaN
    );
  } catch {
    throw new Error("Amount must be a valid number");
  }
  if (amount.isNaN()) {
    throw new Error("Amount must be a valid number");
  }
  if (allowZero ? amount.lt(0) : amount.lte(0)) {
    throw new Error(
      allowZero ? "Amount cannot be negative" : "Amount must be greater than 0"
    );
  }
  return amount.toDecimalPlaces(2);
}

function parseChequeDate(value: string | Date | null | undefined): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    throw new Error("Invalid cheque date");
  }
  return date;
}

async function getNextChequeNumber(
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  const result = await tx.chequeLeaf.aggregate({ _max: { chequeNumber: true } });
  return (result._max.chequeNumber ?? 0) + 1;
}

export async function findNextChequeNumber(): Promise<number> {
  return getNextChequeNumber();
}

export async function findAll(options: ChequeLeafListOptions = {}) {
  const page = options.page ?? 1;
  const limit = options.limit ?? 50;
  const skip = (page - 1) * limit;

  const searchRaw = options.search?.trim();
  const searchNumber = searchRaw && /^\d+$/.test(searchRaw)
    ? parseInt(searchRaw, 10)
    : undefined;

  const where: Prisma.ChequeLeafWhereInput = {
    ...(options.status && { status: options.status }),
    ...(searchRaw && {
      OR: [
        { payee: { contains: searchRaw, mode: "insensitive" } },
        { description: { contains: searchRaw, mode: "insensitive" } },
        ...(searchNumber !== undefined ? [{ chequeNumber: searchNumber }] : []),
      ],
    }),
  };

  const [total, data, issuedTotal, summary] = await Promise.all([
    prisma.chequeLeaf.count({ where }),
    prisma.chequeLeaf.findMany({
      where,
      include: { recordedBy: { select: recordedBySelect } },
      orderBy: { chequeNumber: "desc" },
      skip,
      take: limit,
    }),
    options.status === "CANCELLED"
      ? { _sum: { amount: null } }
      : prisma.chequeLeaf.aggregate({
          where: { ...where, status: "ISSUED" },
          _sum: { amount: true },
        }),
    getSummary(),
  ]);

  return {
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
    // Sum of issued (not cancelled) cheques matching the current filters
    issuedAmountTotal: issuedTotal._sum.amount ?? new Prisma.Decimal(0),
    summary,
  };
}

/** Whole-register totals, ignoring search and filters. */
export async function getSummary() {
  const groups = await prisma.chequeLeaf.groupBy({
    by: ["status"],
    _count: { _all: true },
    _sum: { amount: true },
  });
  const issued = groups.find((g) => g.status === "ISSUED");
  const cancelled = groups.find((g) => g.status === "CANCELLED");
  return {
    issuedCount: issued?._count._all ?? 0,
    issuedAmount: issued?._sum.amount ?? new Prisma.Decimal(0),
    cancelledCount: cancelled?._count._all ?? 0,
  };
}

export async function findById(id: string) {
  return prisma.chequeLeaf.findUnique({
    where: { id },
    include: { recordedBy: { select: recordedBySelect } },
  });
}

export async function create(
  data: CreateChequeLeafData,
  performedBy?: string
): Promise<ChequeLeaf> {
  if (!data.payee || !data.payee.trim()) {
    throw new Error("Payee is required");
  }
  const isCancelled = data.status === "CANCELLED";
  if (data.status !== undefined && data.status !== "ISSUED" && !isCancelled) {
    throw new Error("Invalid cheque leaf status");
  }
  if (isCancelled && !data.cancelledReason?.trim()) {
    throw new Error("A reason is required to cancel a cheque leaf");
  }
  const amount = parseAmount(data.amount, { allowZero: isCancelled });
  const chequeDate = parseChequeDate(data.chequeDate);

  const chequeLeaf = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CHEQUE_NUMBER_LOCK_KEY})`;
    const chequeNumber = await getNextChequeNumber(tx);
    return tx.chequeLeaf.create({
      data: {
        chequeNumber,
        payee: data.payee.trim(),
        amount,
        description: data.description?.trim() || null,
        ...(chequeDate && { chequeDate }),
        ...(isCancelled && {
          status: "CANCELLED" as const,
          cancelledReason: data.cancelledReason!.trim(),
          cancelledAt: new Date(),
        }),
        ...(performedBy && { recordedBy: { connect: { id: performedBy } } }),
      },
    });
  });

  await createLog({
    action: "CREATE",
    entityType: "ChequeLeaf",
    entityId: chequeLeaf.id,
    ...(performedBy && { performedBy }),
    newData: chequeLeaf,
  });

  return chequeLeaf;
}

export async function update(
  id: string,
  data: UpdateChequeLeafData,
  performedBy?: string
): Promise<ChequeLeaf> {
  const existing = await prisma.chequeLeaf.findUnique({ where: { id } });
  if (!existing) {
    throw new Error("Cheque leaf not found");
  }
  if (existing.status === "CANCELLED") {
    throw new Error("Cancelled cheque leaves cannot be edited");
  }

  const updateData: Prisma.ChequeLeafUpdateInput = {};
  if (data.payee !== undefined) {
    if (!data.payee.trim()) {
      throw new Error("Payee is required");
    }
    updateData.payee = data.payee.trim();
  }
  if (data.amount !== undefined) {
    updateData.amount = parseAmount(data.amount);
  }
  if (data.description !== undefined) {
    updateData.description = data.description?.trim() || null;
  }
  if (data.chequeDate !== undefined) {
    const chequeDate = parseChequeDate(data.chequeDate);
    if (!chequeDate) {
      throw new Error("Cheque date is required");
    }
    updateData.chequeDate = chequeDate;
  }

  const chequeLeaf = await prisma.chequeLeaf.update({
    where: { id },
    data: updateData,
  });

  await createLog({
    action: "UPDATE",
    entityType: "ChequeLeaf",
    entityId: id,
    ...(performedBy && { performedBy }),
    oldData: existing,
    newData: chequeLeaf,
  });

  return chequeLeaf;
}

/**
 * Mark a leaf as cancelled (spoiled, voided or stopped). The record and its
 * number are kept so the cheque book sequence has no gaps. An amount may be
 * given to correct it on cancel; a cancelled leaf may have an amount of 0.
 */
export async function cancel(
  id: string,
  reason: string | undefined,
  performedBy?: string,
  amount?: number | string
): Promise<ChequeLeaf> {
  const existing = await prisma.chequeLeaf.findUnique({ where: { id } });
  if (!existing) {
    throw new Error("Cheque leaf not found");
  }
  if (existing.status === "CANCELLED") {
    throw new Error("Cheque leaf is already cancelled");
  }
  if (!reason || !reason.trim()) {
    throw new Error("A reason is required to cancel a cheque leaf");
  }
  const newAmount =
    amount === undefined || amount === null
      ? undefined
      : parseAmount(amount, { allowZero: true });

  const chequeLeaf = await prisma.chequeLeaf.update({
    where: { id },
    data: {
      status: "CANCELLED",
      ...(newAmount !== undefined && { amount: newAmount }),
      cancelledReason: reason.trim(),
      cancelledAt: new Date(),
    },
  });

  await createLog({
    action: "UPDATE",
    entityType: "ChequeLeaf",
    entityId: id,
    ...(performedBy && { performedBy }),
    oldData: existing,
    newData: chequeLeaf,
    metadata: { operation: "CANCEL" },
  });

  return chequeLeaf;
}
