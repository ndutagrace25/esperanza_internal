import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

/**
 * Business analytics for directors: day-by-day totals for clients,
 * expenses, revenue, cheque leaves and commissions. Dates are bucketed in Nairobi time.
 * Each list has one row per day that has data; the page adds them
 * up into months, quarters, years or any range of dates.
 */

const TZ = "Africa/Nairobi";

/** Postgres expression: the year, month and date of a UTC timestamp column, in Nairobi time */
function dayParts(column: string): Prisma.Sql {
  const local = Prisma.raw(`(${column} AT TIME ZONE 'UTC' AT TIME ZONE '${TZ}')`);
  return Prisma.sql`EXTRACT(YEAR FROM ${local})::int AS year, EXTRACT(MONTH FROM ${local})::int AS month, TO_CHAR(${local}, 'YYYY-MM-DD') AS date`;
}

export type DayCount = {
  year: number;
  month: number;
  /** YYYY-MM-DD, in Nairobi time */
  date: string;
  count: number;
};

export type DayAmount = {
  year: number;
  month: number;
  /** YYYY-MM-DD, in Nairobi time */
  date: string;
  count: number;
  amount: string;
};

export type ExpenseDay = {
  year: number;
  month: number;
  /** YYYY-MM-DD, in Nairobi time */
  date: string;
  category: string;
  count: number;
  amount: string;
  paid: string;
};

export type ChequeDay = {
  year: number;
  month: number;
  /** YYYY-MM-DD, in Nairobi time */
  date: string;
  issuedCount: number;
  issuedAmount: string;
  cancelledCount: number;
};

/** One commission given out, and where it was recorded */
export type CommissionEntry = {
  year: number;
  month: number;
  /** YYYY-MM-DD, in Nairobi time */
  date: string;
  /** PAYOUT = commission payment on a sale; SALE_ITEM / EXPENSE = older ways of entering it */
  source: "PAYOUT" | "SALE_ITEM" | "EXPENSE";
  /** Sale number, or the expense's description */
  reference: string;
  /** Sales person for payouts, client for sale items */
  name: string | null;
  amount: string;
};

export type AnalyticsReport = {
  /** New clients, by the date they were added (archived clients left out) */
  clients: DayCount[];
  /**
   * Clients who left: a client whose sale was cancelled and who has no other
   * live sale. Counted once, in the month of their latest cancellation.
   */
  clientsLeft: DayCount[];
  /** Approved expenses (incl. partly paid and paid), by expense date */
  expenses: ExpenseDay[];
  /** Money received: paid installments, by payment date */
  revenueCollected: DayAmount[];
  /** Value of sales made (not draft or cancelled), by sale date */
  salesMade: DayAmount[];
  /** Cheque leaves, by cheque date */
  chequeLeaves: ChequeDay[];
  /** Commissions given out, newest first */
  commissions: CommissionEntry[];
};

/**
 * Matches "commission(s)" as a whole word, so "testing and commissioning"
 * is not mistaken for a sales commission.
 */
const COMMISSION_WORD = "\\mcommissions?\\M";

type RawAmountRow = {
  year: number;
  month: number;
  date: string;
  count: bigint;
  amount: unknown;
};

function toAmountRows(rows: RawAmountRow[]): DayAmount[] {
  return rows.map((r) => ({
    year: r.year,
    month: r.month,
    date: r.date,
    count: Number(r.count),
    amount: String(r.amount ?? "0"),
  }));
}

export async function getReport(): Promise<AnalyticsReport> {
  const [clients, clientsLeft, expenses, collected, sales, cheques, commissions] = await Promise.all([
    prisma.$queryRaw<{ year: number; month: number; date: string; count: bigint }[]>(Prisma.sql`
      SELECT ${dayParts(`"createdAt"`)}, COUNT(*)::bigint AS count
      FROM "clients"
      WHERE "status" <> 'archived'::"ClientStatus"
      GROUP BY 1, 2, 3
      ORDER BY 3
    `),
    // A sale only becomes CANCELLED through "delete", which writes a DELETE
    // system log; that log's time is when the client left (updatedAt as fallback).
    prisma.$queryRaw<{ year: number; month: number; date: string; count: bigint }[]>(Prisma.sql`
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
      SELECT ${dayParts(`"leftAt"`)}, COUNT(*)::bigint AS count
      FROM left_clients
      GROUP BY 1, 2, 3
      ORDER BY 3
    `),
    prisma.$queryRaw<
      {
        year: number;
        month: number;
        date: string;
        category: string;
        count: bigint;
        amount: unknown;
        paid: unknown;
      }[]
    >(Prisma.sql`
      SELECT ${dayParts(`e."expenseDate"`)},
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
      GROUP BY 1, 2, 3, 4
      ORDER BY 3, 4
    `),
    prisma.$queryRaw<RawAmountRow[]>(Prisma.sql`
      SELECT ${dayParts(`"paidAt"`)},
        COUNT(*)::bigint AS count,
        COALESCE(SUM("amount"), 0) AS amount
      FROM "sale_installments"
      WHERE "status" = 'PAID'::"InstallmentStatus"
      GROUP BY 1, 2, 3
      ORDER BY 3
    `),
    prisma.$queryRaw<RawAmountRow[]>(Prisma.sql`
      SELECT ${dayParts(`"saleDate"`)},
        COUNT(*)::bigint AS count,
        COALESCE(SUM("totalAmount"), 0) AS amount
      FROM "sales"
      WHERE "status" NOT IN ('DRAFT'::"SaleStatus", 'CANCELLED'::"SaleStatus")
      GROUP BY 1, 2, 3
      ORDER BY 3
    `),
    prisma.$queryRaw<
      {
        year: number;
        month: number;
        date: string;
        issued_count: bigint;
        issued_amount: unknown;
        cancelled_count: bigint;
      }[]
    >(Prisma.sql`
      SELECT ${dayParts(`"cheque_date"`)},
        COUNT(*) FILTER (WHERE "status" = 'ISSUED'::"ChequeLeafStatus")::bigint AS issued_count,
        COALESCE(SUM("amount") FILTER (WHERE "status" = 'ISSUED'::"ChequeLeafStatus"), 0) AS issued_amount,
        COUNT(*) FILTER (WHERE "status" = 'CANCELLED'::"ChequeLeafStatus")::bigint AS cancelled_count
      FROM "cheque_leaves"
      WHERE "status" <> 'UNUSED'::"ChequeLeafStatus"
      GROUP BY 1, 2, 3
      ORDER BY 3
    `),
    // Commissions were entered as a sale item or an expense before sales had
    // their own commission payments. A sale item is skipped when its sale also
    // has commission payments, so the same commission is not counted twice.
    prisma.$queryRaw<
      {
        year: number;
        month: number;
        date: string;
        source: CommissionEntry["source"];
        reference: string;
        name: string | null;
        amount: unknown;
      }[]
    >(Prisma.sql`
      WITH given AS (
        SELECT cp."paymentDate" AS "at", 'PAYOUT' AS source,
          s."saleNumber" AS reference, sp."name" AS name, cp."amount" AS amount
        FROM "sale_commission_payments" cp
        JOIN "sales" s ON s."id" = cp."saleId"
        LEFT JOIN "sales_people" sp ON sp."id" = s."commissionSalesPersonId"
        UNION ALL
        SELECT s."saleDate", 'SALE_ITEM', s."saleNumber", cl."companyName", ABS(si."totalPrice")
        FROM "sale_items" si
        JOIN "sales" s ON s."id" = si."saleId"
        JOIN "clients" cl ON cl."id" = s."clientId"
        JOIN "products" p ON p."id" = si."productId"
        LEFT JOIN "product_categories" pc ON pc."id" = p."categoryId"
        WHERE s."status" NOT IN ('DRAFT'::"SaleStatus", 'CANCELLED'::"SaleStatus")
          AND (p."name" ~* ${COMMISSION_WORD} OR pc."name" ~* ${COMMISSION_WORD})
          AND NOT EXISTS (
            SELECT 1 FROM "sale_commission_payments" cp WHERE cp."saleId" = s."id"
          )
        UNION ALL
        SELECT e."expenseDate", 'EXPENSE', e."description", NULL,
          CASE WHEN e."status" = 'PAID'::"ExpenseStatus" THEN e."amount" ELSE e."amountPaid" END
        FROM "expenses" e
        JOIN "expense_categories" c ON c."id" = e."categoryId"
        WHERE e."status" IN ('PARTIALLY_PAID'::"ExpenseStatus", 'PAID'::"ExpenseStatus")
          AND (e."description" ~* ${COMMISSION_WORD} OR c."name" ~* ${COMMISSION_WORD})
      )
      SELECT ${dayParts(`"at"`)},
        source, reference, name, amount
      FROM given
      ORDER BY "at" DESC
    `),
  ]);

  return {
    clients: clients.map((r) => ({
      year: r.year,
      month: r.month,
      date: r.date,
      count: Number(r.count),
    })),
    clientsLeft: clientsLeft.map((r) => ({
      year: r.year,
      month: r.month,
      date: r.date,
      count: Number(r.count),
    })),
    expenses: expenses.map((r) => ({
      year: r.year,
      month: r.month,
      date: r.date,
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
      date: r.date,
      issuedCount: Number(r.issued_count),
      issuedAmount: String(r.issued_amount ?? "0"),
      cancelledCount: Number(r.cancelled_count),
    })),
    commissions: commissions.map((r) => ({
      ...r,
      amount: String(r.amount ?? "0"),
    })),
  };
}
