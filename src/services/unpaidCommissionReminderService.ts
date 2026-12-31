import { normalizeMobile } from "./clientLicenseService.js";
import { getDirectors, type Recipient } from "./pendingSalesReminderService.js";
import { getCommissionSummary, type CommissionSummary } from "./saleService.js";
import { sendSingleSms } from "./smsService.js";

/**
 * Unpaid commission reminder for directors (10th and 25th of each month): who is still
 * owed commission, and a prompt to record payouts already made. Figures come from the
 * same summary as the Commissions page, so the two always agree.
 */

/** Names listed in the SMS before the rest are summed up as "and N more" */
const MAX_NAMES = 5;
const RETRY_DELAY_MS = 5000;

export type UnpaidCommissionReminderResult = {
  peopleOwed: number;
  totalOwed: number;
  smsSent: number;
  errors: string[];
};

function money(amount: number): string {
  return `KES ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Sales people still owed commission, largest amount first */
export function getOwed(
  summary: CommissionSummary
): Array<{ name: string; amount: number }> {
  return summary.bySalesPerson
    .map((row) => ({
      name: row.salesPerson.name,
      amount: Number(row.totalOutstanding),
    }))
    .filter((person) => person.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

export function buildSms(
  owed: Array<{ name: string; amount: number }>,
  firstName: string | null
): string {
  const total = owed.reduce((sum, person) => sum + person.amount, 0);
  const names = owed
    .slice(0, MAX_NAMES)
    .map((person) => `${person.name} ${money(person.amount)}`)
    .join("; ");
  const more =
    owed.length > MAX_NAMES ? `; and ${owed.length - MAX_NAMES} more` : "";
  return (
    `${firstName ? `Hi ${firstName}, ` : ""}unpaid commission: ${money(total)} ` +
    `owed to ${owed.length} ${owed.length === 1 ? "person" : "people"}. ` +
    `${names}${more}. ` +
    `If already paid, please record it on the Commissions page.`
  );
}

/** SMS every active director. Nothing is sent when no commission is owed. */
export async function sendUnpaidCommissionReminder(): Promise<UnpaidCommissionReminderResult> {
  const owed = getOwed(await getCommissionSummary());
  const result: UnpaidCommissionReminderResult = {
    peopleOwed: owed.length,
    totalOwed: owed.reduce((sum, person) => sum + person.amount, 0),
    smsSent: 0,
    errors: [],
  };
  if (owed.length === 0) return result;

  const directors: Recipient[] = await getDirectors();
  for (const director of directors) {
    const who = director.firstName ?? director.phone ?? "director";
    const mobile = normalizeMobile(director.phone);
    if (!mobile) {
      result.errors.push(`${who}: no valid phone number`);
      continue;
    }
    const message = buildSms(owed, director.firstName);
    try {
      try {
        await sendSingleSms({ mobile, message });
      } catch {
        // One retry after a short pause: the SMS API occasionally drops a request
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        await sendSingleSms({ mobile, message });
      }
      result.smsSent++;
    } catch (err) {
      result.errors.push(
        `SMS to ${who}: ${err instanceof Error ? err.message : "failed"}`
      );
    }
  }
  return result;
}
