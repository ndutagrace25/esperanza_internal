import { prisma } from "../lib/prisma.js";
import { normalizeMobile } from "./clientLicenseService.js";
import {
  describeDaysLeft,
  DUE_DAYS,
  nairobiToday,
  withDaysLeft,
  type ClientDomainWithDays,
} from "./clientDomainService.js";
import { getDirectors } from "./pendingSalesReminderService.js";
import { sendSingleSms } from "./smsService.js";

/**
 * Domain renewal reminders for directors. Checked daily, but each domain is only
 * included when it reaches a new stage: 14, 7, 3 and 1 days before, on the day, and
 * once after the date has passed. The stage reached is stored on the domain, so a
 * missed day is caught up and a domain added late is still announced.
 */
const STAGES = [0, 1, 3, 7, DUE_DAYS];
const EXPIRED_STAGE = -1;

/** Domains listed in the SMS before the rest are summed up as "and N more" */
const MAX_LISTED = 5;
const RETRY_DELAY_MS = 5000;

export type ClientDomainReminderResult = {
  domains: number;
  smsSent: number;
  errors: string[];
};

/** null when the renewal is still more than DUE_DAYS away */
export function getStage(daysLeft: number): number | null {
  if (daysLeft < 0) return EXPIRED_STAGE;
  return STAGES.find((stage) => daysLeft <= stage) ?? null;
}

/** Domains that reached a new stage, soonest first. Archived clients are left out. */
async function getDomainsToRemind(now: Date): Promise<ClientDomainWithDays[]> {
  const today = nairobiToday(now);
  const lastDay = new Date(today);
  lastDay.setUTCDate(lastDay.getUTCDate() + DUE_DAYS);
  const rows = await prisma.clientDomain.findMany({
    where: {
      renewalDate: { lte: lastDay },
      client: { status: { not: "archived" } },
    },
    include: {
      client: { select: { id: true, companyName: true, status: true } },
    },
    orderBy: [{ renewalDate: "asc" }, { domainName: "asc" }],
  });
  return rows
    .map((row) => withDaysLeft(row, today))
    .filter((domain) => {
      const stage = getStage(domain.daysLeft);
      return (
        stage !== null &&
        (domain.lastReminderStage === null || stage < domain.lastReminderStage)
      );
    });
}

export function buildSms(
  domains: ClientDomainWithDays[],
  firstName: string | null
): string {
  const list = domains
    .slice(0, MAX_LISTED)
    .map((domain) => {
      const verb = domain.daysLeft < 0 ? "was due" : "due";
      return `${domain.domainName} (${domain.client.companyName}) ${verb} ${describeDaysLeft(domain.daysLeft)}`;
    })
    .join("; ");
  const more =
    domains.length > MAX_LISTED
      ? `; and ${domains.length - MAX_LISTED} more`
      : "";
  return (
    `${firstName ? `Hi ${firstName}, ` : ""}` +
    `client ${domains.length === 1 ? "domain needs" : "domains need"} renewal: ` +
    `${list}${more}. ` +
    `Once renewed, update the date on the Clients Domains page.`
  );
}

/** SMS every active director. Nothing is sent when no domain reached a new stage. */
export async function sendClientDomainReminders(
  now: Date = new Date()
): Promise<ClientDomainReminderResult> {
  const domains = await getDomainsToRemind(now);
  const result: ClientDomainReminderResult = {
    domains: domains.length,
    smsSent: 0,
    errors: [],
  };
  if (domains.length === 0) return result;

  for (const director of await getDirectors()) {
    const who = director.firstName ?? director.phone ?? "director";
    const mobile = normalizeMobile(director.phone);
    if (!mobile) {
      result.errors.push(`${who}: no valid phone number`);
      continue;
    }
    const message = buildSms(domains, director.firstName);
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

  // If nobody could be reached, tomorrow's run tries these again
  if (result.smsSent > 0) {
    for (const domain of domains) {
      await prisma.clientDomain.updateMany({
        // Not if it was renewed in the meantime
        where: { id: domain.id, renewalDate: domain.renewalDate },
        data: { lastReminderStage: getStage(domain.daysLeft) },
      });
    }
  }
  return result;
}
