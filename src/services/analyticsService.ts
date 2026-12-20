import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

/**
 * Business analytics for directors: month-by-month totals for clients,
 * expenses, revenue and cheque leaves. Dates are bucketed in Nairobi time.
 * Each list has one row per (year, month) that has data; the page adds them
 * up into years, quarters and so on.
 */

const TZ = "Africa/Nairobi";

/** Postgres expression: the year and month of a UTC timestamp column, in Nairobi time */
function yearMonth(column: string): Prisma.Sql {
  const local = Prisma.raw(`(${column} AT TIME ZONE 'UTC' AT TIME ZONE '${TZ}')`);
  return Prisma.sql`EXTRACT(YEAR FROM ${local})::int AS year, EXTRACT(MONTH FROM ${local})::int AS month`;
}

export type MonthCount = { year: number; month: number; count: number };

export type MonthAmount = {
  year: number;
  month: number;
  count: number;
  amount: string;
};

export type ExpenseMonth = {
  year: number;
  month: number;
  category: string;
  count: number;
  amount: string;
  paid: string;
};

export type ChequeMonth = {
  year: number;
  month: number;
  issuedCount: number;
  issuedAmount: string;
  cancelledCount: number;
};

export type AnalyticsReport = {
  /** New clients, by the date they were added (archived clients left out) */
  clients: MonthCount[];
  /**
   * Clients who left: a client whose sale was cancelled and who has no other
   * live sale. Counted once, in the month of their latest cancellation.
   */
  clientsLeft: MonthCount[];
  /** Approved expenses (incl. partly paid and paid), by expense date */
  expenses: ExpenseMonth[];
  /** Money received: paid installments, by payment date */
  revenueCollected: MonthAmount[];
  /** Value of sales made (not draft or cancelled), by sale date */
  salesMade: MonthAmount[];
  /** Cheque leaves, by cheque date */
  chequeLeaves: ChequeMonth[];
};

type RawAmountRow = { year: number; month: number; count: bigint; amount: unknown };

function toAmountRows(rows: RawAmountRow[]): MonthAmount[] {
  return rows.map((r) => ({
    year: r.year,
    month: r.month,
    count: Number(r.count),
    amount: String(r.amount ?? "0"),
  }));
}

export async function getReport(): Promise<AnalyticsReport> {
  const [clients, clientsLeft, expenses, collected, sales, cheques] = await Promise.all([
    prisma.$queryRaw<{ year: number; month: number; count: bigint }[]>(Prisma.sql`
      SELECT ${yearMonth(`"createdAt"`)}, COUNT(*)::bigint AS count
      FROM "clients"
      WHERE "status" <> 'archived'::"ClientStatus"
      GROUP BY 1, 2
      ORDER BY 1, 2
    `),
    // A sale only becomes CANCELLED through "delete", which writes a DELETE
    // system log; that log's time is when the client left (updatedAt as fallback).
    prisma.$queryRaw<{ year: number; month: number; count: bigint }[]>(Prisma.sql`
      WITH cancelled AS (
        SELECT s."clientId", COALESCE(l."at", s."updatedAt") AS "leftAt"
        FROM "sales" s
        LEFT JOIN LATERAL (
          SELECT MAX(sl."createdAt") AS "at"
          FROM "system_logs" sl
          WHERE sl."entityType" = 'Sale'
            AND sl."action" = 'DELETE'
            AND sl."entityId" = s."id"
        ) l ON true
        WHERE s."status" = 'CANCELLED'::"SaleStatus"
      ),
      left_clients AS (
        SELECT c."clientId", MAX(c."leftAt") AS "leftAt"
        FROM cancelled c
        WHERE NOT EXISTS (
          SELECT 1 FROM "sales" s2
          WHERE s2."clientId" = c."clientId"
            AND s2."status" NOT IN ('DRAFT'::"SaleStatus", 'CANCELLED'::"SaleStatus")
        )
        GROUP BY c."clientId"
      )
      SELECT ${yearMonth(`"leftAt"`)}, COUNT(*)::bigint AS count
      FROM left_clients
      GROUP BY 1, 2
      ORDER BY 1, 2
    `),
    prisma.$queryRaw<
      {
        year: number;
        month: number;
        category: string;
        count: bigint;
        amount: unknown;
        paid: unknown;
      }[]
    >(Prisma.sql`
      SELECT ${yearMonth(`e."expenseDate"`)},
        c."name" AS category,
        COUNT(*)::bigint AS count,
        COALESCE(SUM(e."amount"), 0) AS amount,
        COALESCE(SUM(e."amountPaid"), 0) AS paid
      FROM "expenses" e
      JOIN "expense_categories" c ON c."id" = e."categoryId"
      WHERE e."status" IN (
        'APPROVED'::"ExpenseStatus",
        'PARTIALLY_PAID'::"ExpenseStatus",
        'PAID'::"ExpenseStatus"
      )
      GROUP BY 1, 2, 3
      ORDER BY 1, 2, 3
    `),
    prisma.$queryRaw<RawAmountRow[]>(Prisma.sql`
      SELECT ${yearMonth(`"paidAt"`)},
        COUNT(*)::bigint AS count,
        COALESCE(SUM("amount"), 0) AS amount
      FROM "sale_installments"
      WHERE "status" = 'PAID'::"InstallmentStatus"
      GROUP BY 1, 2
      ORDER BY 1, 2
    `),
    prisma.$queryRaw<RawAmountRow[]>(Prisma.sql`
      SELECT ${yearMonth(`"saleDate"`)},
        COUNT(*)::bigint AS count,
        COALESCE(SUM("totalAmount"), 0) AS amount
      FROM "sales"
      WHERE "status" NOT IN ('DRAFT'::"SaleStatus", 'CANCELLED'::"SaleStatus")
      GROUP BY 1, 2
      ORDER BY 1, 2
    `),
    prisma.$queryRaw<
      {
        year: number;
        month: number;
        issued_count: bigint;
        issued_amount: unknown;
        cancelled_count: bigint;
      }[]
    >(Prisma.sql`
      SELECT ${yearMonth(`"cheque_date"`)},
        COUNT(*) FILTER (WHERE "status" = 'ISSUED'::"ChequeLeafStatus")::bigint AS issued_count,
        COALESCE(SUM("amount") FILTER (WHERE "status" = 'ISSUED'::"ChequeLeafStatus"), 0) AS issued_amount,
        COUNT(*) FILTER (WHERE "status" = 'CANCELLED'::"ChequeLeafStatus")::bigint AS cancelled_count
      FROM "cheque_leaves"
      GROUP BY 1, 2
      ORDER BY 1, 2
    `),
  ]);

  return {
    clients: clients.map((r) => ({
      year: r.year,
      month: r.month,
      count: Number(r.count),
    })),
    clientsLeft: clientsLeft.map((r) => ({
      year: r.year,
      month: r.month,
      count: Number(r.count),
    })),
    expenses: expenses.map((r) => ({
      year: r.year,
      month: r.month,
      category: r.category,
      count: Number(r.count),
      amount: String(r.amount ?? "0"),
      paid: String(r.paid ?? "0"),
    })),
    revenueCollected: toAmountRows(collected),
    salesMade: toAmountRows(sales),
    chequeLeaves: cheques.map((r) => ({
      year: r.year,
      month: r.month,
      issuedCount: Number(r.issued_count),
      issuedAmount: String(r.issued_amount ?? "0"),
      cancelledCount: Number(r.cancelled_count),
    })),
  };
}
