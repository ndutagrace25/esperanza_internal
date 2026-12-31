import { prisma } from "../lib/prisma.js";
import { normalizeMobile } from "./clientLicenseService.js";
import { sendSingleSms } from "./smsService.js";
import { sendEmail } from "../utils/email.js";

/**
 * Pending sales reminder for directors (5th and 20th of each month):
 * an SMS summary of what clients owe, and an email with the per-client
 * breakdown and a CSV of every unpaid sale.
 *
 * "Pending" matches the Sales page's unpaid totals: any sale that is not
 * cancelled and whose paid amount is below its total.
 */

const TZ = "Africa/Nairobi";

export type PendingSale = {
  saleNumber: string;
  saleDate: Date;
  clientId: string;
  companyName: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  status: string;
  total: number;
  paid: number;
  balance: number;
  monthlyInstallment: number | null;
  lastPaymentAt: Date | null;
  extensionDueDate: Date | null;
};

export type ClientBalance = {
  companyName: string;
  contactPerson: string | null;
  phone: string | null;
  saleCount: number;
  total: number;
  paid: number;
  balance: number;
  lastPaymentAt: Date | null;
};

export type PendingSalesSummary = {
  sales: PendingSale[];
  /** One row per client, largest balance first */
  clients: ClientBalance[];
  totalBalance: number;
  totalValue: number;
  totalPaid: number;
};

export type Recipient = {
  firstName: string | null;
  email: string | null;
  phone: string | null;
};

export type PendingSalesReminderResult = {
  pendingSales: number;
  clientsOwing: number;
  totalBalance: number;
  smsSent: number;
  emailsSent: number;
  errors: string[];
};

function money(n: number, decimals = 2): string {
  return `KES ${n.toLocaleString("en-KE", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function formatDate(d: Date | null): string {
  if (!d) return "";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: TZ,
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function csvCell(value: string | number | null): string {
  if (value === null) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function getPendingSalesSummary(): Promise<PendingSalesSummary> {
  const rows = await prisma.sale.findMany({
    where: { status: { not: "CANCELLED" } },
    select: {
      saleNumber: true,
      saleDate: true,
      status: true,
      totalAmount: true,
      paidAmount: true,
      agreedMonthlyInstallmentAmount: true,
      requestedPaymentDateExtension: true,
      paymentExtensionDueDate: true,
      client: {
        select: {
          id: true,
          companyName: true,
          contactPerson: true,
          phone: true,
          email: true,
        },
      },
      installments: {
        where: { status: "PAID" },
        orderBy: { paidAt: "desc" },
        take: 1,
        select: { paidAt: true },
      },
    },
    orderBy: { saleDate: "asc" },
  });

  const sales: PendingSale[] = rows
    .map((s) => {
      const total = Number(s.totalAmount);
      const paid = Number(s.paidAmount);
      return {
        saleNumber: s.saleNumber,
        saleDate: s.saleDate,
        clientId: s.client.id,
        companyName: s.client.companyName,
        contactPerson: s.client.contactPerson,
        phone: s.client.phone,
        email: s.client.email,
        status: s.status,
        total,
        paid,
        balance: Math.round((total - paid) * 100) / 100,
        monthlyInstallment:
          s.agreedMonthlyInstallmentAmount !== null
            ? Number(s.agreedMonthlyInstallmentAmount)
            : null,
        lastPaymentAt: s.installments[0]?.paidAt ?? null,
        extensionDueDate: s.requestedPaymentDateExtension
          ? s.paymentExtensionDueDate
          : null,
      };
    })
    .filter((s) => s.balance > 0)
    .sort((a, b) => b.balance - a.balance);

  const byClient = new Map<string, ClientBalance>();
  for (const s of sales) {
    const c = byClient.get(s.clientId) ?? {
      companyName: s.companyName,
      contactPerson: s.contactPerson,
      phone: s.phone,
      saleCount: 0,
      total: 0,
      paid: 0,
      balance: 0,
      lastPaymentAt: null,
    };
    c.saleCount++;
    c.total += s.total;
    c.paid += s.paid;
    c.balance += s.balance;
    if (s.lastPaymentAt && (!c.lastPaymentAt || s.lastPaymentAt > c.lastPaymentAt)) {
      c.lastPaymentAt = s.lastPaymentAt;
    }
    byClient.set(s.clientId, c);
  }
  const clients = [...byClient.values()].sort((a, b) => b.balance - a.balance);

  return {
    sales,
    clients,
    totalBalance: sales.reduce((sum, s) => sum + s.balance, 0),
    totalValue: sales.reduce((sum, s) => sum + s.total, 0),
    totalPaid: sales.reduce((sum, s) => sum + s.paid, 0),
  };
}

/** Short SMS: the total owed and the three biggest balances */
export function buildSms(
  summary: PendingSalesSummary,
  firstName: string | null,
  now: Date
): string {
  const n = summary.clients.length;
  const top = summary.clients
    .slice(0, 3)
    .map((c) => `${c.companyName} ${money(c.balance, 0)}`)
    .join("; ");
  return (
    `${firstName ? `Hi ${firstName}, ` : ""}pending sales as at ${formatDate(now)}: ` +
    `${money(summary.totalBalance, 0)} owed by ${n} client${n === 1 ? "" : "s"} ` +
    `on ${summary.sales.length} sale${summary.sales.length === 1 ? "" : "s"}. ` +
    `${n > 3 ? "Largest" : "Owing"}: ${top}. Full list sent to your email.`
  );
}

/** CSV of every unpaid sale, largest balance first, with a total line */
export function buildCsv(summary: PendingSalesSummary): string {
  const header = [
    "Client",
    "Contact Person",
    "Phone",
    "Email",
    "Sale Number",
    "Sale Date",
    "Status",
    "Sale Total (KES)",
    "Paid (KES)",
    "Balance (KES)",
    "Agreed Monthly Installment (KES)",
    "Last Payment",
    "Extension Due Date",
  ];
  const lines = summary.sales.map((s) =>
    [
      s.companyName,
      s.contactPerson,
      s.phone,
      s.email,
      s.saleNumber,
      formatDate(s.saleDate),
      s.status,
      s.total.toFixed(2),
      s.paid.toFixed(2),
      s.balance.toFixed(2),
      s.monthlyInstallment !== null ? s.monthlyInstallment.toFixed(2) : null,
      s.lastPaymentAt ? formatDate(s.lastPaymentAt) : "No payment yet",
      formatDate(s.extensionDueDate),
    ]
      .map(csvCell)
      .join(",")
  );
  const totals = [
    "TOTAL",
    "",
    "",
    "",
    `${summary.sales.length} sales`,
    "",
    "",
    summary.totalValue.toFixed(2),
    summary.totalPaid.toFixed(2),
    summary.totalBalance.toFixed(2),
    "",
    "",
    "",
  ]
    .map(csvCell)
    .join(",");
  return [header.map(csvCell).join(","), ...lines, totals].join("\r\n") + "\r\n";
}

export function buildEmailHtml(
  summary: PendingSalesSummary,
  firstName: string | null,
  now: Date
): string {
  const cell = "padding: 8px; border-bottom: 1px solid #eee;";
  const num = `${cell} text-align: right; white-space: nowrap;`;
  const rows = summary.clients
    .map(
      (c, i) => `
        <tr>
          <td style="${cell}">${i + 1}</td>
          <td style="${cell}"><strong>${escapeHtml(c.companyName)}</strong>${
            c.contactPerson || c.phone
              ? `<div style="font-size: 12px; color: #666;">${escapeHtml(
                  [c.contactPerson, c.phone].filter(Boolean).join(" · ")
                )}</div>`
              : ""
          }</td>
          <td style="${num}">${c.saleCount}</td>
          <td style="${num}">${money(c.total)}</td>
          <td style="${num}">${money(c.paid)}</td>
          <td style="${num} font-weight: bold; color: #b91c1c;">${money(c.balance)}</td>
          <td style="${cell} white-space: nowrap;">${
            c.lastPaymentAt ? formatDate(c.lastPaymentAt) : "No payment yet"
          }</td>
        </tr>`
    )
    .join("");

  const stat = (label: string, value: string, color = "#111") => `
    <td style="padding: 12px; text-align: center; background: #fff; border: 1px solid #ddd;">
      <div style="font-size: 12px; color: #666; text-transform: uppercase;">${label}</div>
      <div style="font-size: 20px; font-weight: bold; color: ${color};">${value}</div>
    </td>`;

  return `
    <!DOCTYPE html>
    <html>
    <head><meta charset="utf-8"></head>
    <body style="font-family: Arial, sans-serif; line-height: 1.5; color: #333;">
      <div style="max-width: 800px; margin: 0 auto; padding: 20px;">
        <div style="background-color: #b91c1c; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">Pending Sales Reminder</h1>
          <div>As at ${formatDate(now)}</div>
        </div>
        <div style="padding: 20px; background-color: #f9f9f9;">
          <p>Dear ${firstName ? escapeHtml(firstName) : "Director"},</p>
          <p>These clients still owe us money. The breakdown by client is below,
          and every unpaid sale is in the attached CSV.</p>

          <table style="width: 100%; border-collapse: separate; border-spacing: 8px 0; margin: 15px 0;">
            <tr>
              ${stat("Total owed", money(summary.totalBalance), "#b91c1c")}
              ${stat("Clients owing", String(summary.clients.length))}
              ${stat("Unpaid sales", String(summary.sales.length))}
            </tr>
          </table>

          <div style="background: #fff; border: 1px solid #ddd; overflow-x: auto;">
            <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
              <thead>
                <tr style="background-color: #f3f4f6; text-align: left;">
                  <th style="padding: 8px;">#</th>
                  <th style="padding: 8px;">Client</th>
                  <th style="padding: 8px; text-align: right;">Sales</th>
                  <th style="padding: 8px; text-align: right;">Sale value</th>
                  <th style="padding: 8px; text-align: right;">Paid</th>
                  <th style="padding: 8px; text-align: right;">Balance</th>
                  <th style="padding: 8px;">Last payment</th>
                </tr>
              </thead>
              <tbody>${rows}
                <tr style="font-weight: bold; background-color: #f3f4f6;">
                  <td style="${cell}"></td>
                  <td style="${cell}">Total</td>
                  <td style="${num}">${summary.sales.length}</td>
                  <td style="${num}">${money(summary.totalValue)}</td>
                  <td style="${num}">${money(summary.totalPaid)}</td>
                  <td style="${num} color: #b91c1c;">${money(summary.totalBalance)}</td>
                  <td style="${cell}"></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <div style="text-align: center; padding: 20px; color: #666; font-size: 12px;">
          <p>This is an automated message from Esperanza Internal System. Please do not reply.</p>
        </div>
      </div>
    </body>
    </html>
  `;
}

function buildEmailText(summary: PendingSalesSummary, now: Date): string {
  return [
    `Pending Sales Reminder - as at ${formatDate(now)}`,
    "",
    `Total owed: ${money(summary.totalBalance)}`,
    `Clients owing: ${summary.clients.length}`,
    `Unpaid sales: ${summary.sales.length}`,
    "",
    ...summary.clients.map(
      (c, i) =>
        `${i + 1}. ${c.companyName}: ${money(c.balance)} owed on ${c.saleCount} sale(s)`
    ),
    "",
    "Every unpaid sale is in the attached CSV.",
  ].join("\n");
}

export async function getDirectors(): Promise<Recipient[]> {
  return prisma.employee.findMany({
    where: { status: "active", role: { name: "DIRECTOR" } },
    select: { firstName: true, email: true, phone: true },
  });
}

/**
 * Send the reminder to every active director, or only to `onlyTo` when given
 * (used for testing). Nothing is sent when no sales are pending.
 */
export async function sendPendingSalesReminder(
  now: Date = new Date(),
  options: { onlyTo?: Recipient[] } = {}
): Promise<PendingSalesReminderResult> {
  const summary = await getPendingSalesSummary();
  const result: PendingSalesReminderResult = {
    pendingSales: summary.sales.length,
    clientsOwing: summary.clients.length,
    totalBalance: summary.totalBalance,
    smsSent: 0,
    emailsSent: 0,
    errors: [],
  };
  if (summary.sales.length === 0) return result;

  const recipients = options.onlyTo ?? (await getDirectors());
  const csv = buildCsv(summary);
  const fileDate = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
  const text = buildEmailText(summary, now);

  for (const r of recipients) {
    const who = r.firstName ?? r.email ?? r.phone ?? "recipient";

    const mobile = normalizeMobile(r.phone);
    if (mobile) {
      try {
        const message = buildSms(summary, r.firstName, now);
        try {
          await sendSingleSms({ mobile, message });
        } catch {
          // One retry after a short pause: the SMS API occasionally drops a request
          await new Promise((resolve) => setTimeout(resolve, 5000));
          await sendSingleSms({ mobile, message });
        }
        result.smsSent++;
      } catch (err) {
        result.errors.push(
          `SMS to ${who}: ${err instanceof Error ? err.message : "failed"}`
        );
      }
    } else {
      result.errors.push(`${who}: no valid phone number`);
    }

    if (r.email) {
      try {
        await sendEmail({
          to: r.email,
          subject: `Pending Sales: ${money(summary.totalBalance, 0)} owed by ${summary.clients.length} client(s) - ${formatDate(now)}`,
          html: buildEmailHtml(summary, r.firstName, now),
          text,
          attachments: [
            {
              filename: `pending-sales-${fileDate}.csv`,
              content: csv,
              contentType: "text/csv",
            },
          ],
        });
        result.emailsSent++;
      } catch (err) {
        result.errors.push(
          `Email to ${who}: ${err instanceof Error ? err.message : "failed"}`
        );
      }
    } else {
      result.errors.push(`${who}: no email address`);
    }
  }

  return result;
}
