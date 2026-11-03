import { prisma } from "../lib/prisma.js";
import { normalizeMobile } from "./clientLicenseService.js";
import { sendSingleSms } from "./smsService.js";

/** Subscriptions expiring within this many days (today included) are flagged. */
export const EXPIRY_ALERT_DAYS = 3;

/** Africa/Nairobi is UTC+3 all year (no daylight saving). */
const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionExpiryAlertResult = {
  expiringCount: number;
  directorSmsSent: number;
  errors: string[];
};

/** Midnight (Nairobi) at the start of the given instant's Nairobi day, as a UTC Date. */
function startOfNairobiDay(date: Date): Date {
  const local = date.getTime() + NAIROBI_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS - NAIROBI_OFFSET_MS);
}

function formatNairobiDate(date: Date): string {
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Africa/Nairobi",
  });
}

function describeDaysLeft(daysLeft: number): string {
  if (daysLeft <= 0) return "today";
  if (daysLeft === 1) return "tomorrow";
  return `in ${daysLeft} days`;
}

/**
 * Active subscriptions of active clients whose expiry date falls between today
 * and EXPIRY_ALERT_DAYS days from today (Nairobi calendar days). Subscriptions
 * that already expired on an earlier day are not included.
 */
export async function getSubscriptionsExpiringSoon(now: Date = new Date()) {
  const todayStart = startOfNairobiDay(now);
  const windowEnd = new Date(
    todayStart.getTime() + (EXPIRY_ALERT_DAYS + 1) * DAY_MS - 1
  );

  const subscriptions = await prisma.clientSubscription.findMany({
    where: {
      status: "active",
      expiryDate: { gte: todayStart, lte: windowEnd },
      client: { status: "active" },
    },
    select: {
      id: true,
      code: true,
      expiryDate: true,
      client: { select: { companyName: true } },
    },
    orderBy: { expiryDate: "asc" },
  });

  return subscriptions.map((s) => ({
    ...s,
    daysLeft: Math.floor(
      (startOfNairobiDay(s.expiryDate).getTime() - todayStart.getTime()) /
        DAY_MS
    ),
  }));
}

/**
 * SMS every active director a list of client subscriptions expiring in
 * EXPIRY_ALERT_DAYS days or less. Nothing is sent when none are expiring.
 */
export async function notifyDirectorsOfExpiringSubscriptions(
  now: Date = new Date()
): Promise<SubscriptionExpiryAlertResult> {
  const expiring = await getSubscriptionsExpiringSoon(now);
  const result: SubscriptionExpiryAlertResult = {
    expiringCount: expiring.length,
    directorSmsSent: 0,
    errors: [],
  };
  if (expiring.length === 0) return result;

  const directors = await prisma.employee.findMany({
    where: { status: "active", role: { name: "DIRECTOR" } },
    select: { firstName: true, phone: true },
  });

  const lines = expiring
    .map(
      (s) =>
        `${s.client.companyName} - ${describeDaysLeft(s.daysLeft)} (${formatNairobiDate(s.expiryDate)})`
    )
    .join("; ");
  const heading =
    expiring.length === 1
      ? `1 client subscription expires in ${EXPIRY_ALERT_DAYS} days or less`
      : `${expiring.length} client subscriptions expire in ${EXPIRY_ALERT_DAYS} days or less`;

  for (const director of directors) {
    const mobile = normalizeMobile(director.phone);
    if (!mobile) {
      result.errors.push(`${director.firstName}: no valid phone number`);
      continue;
    }
    try {
      await sendSingleSms({
        mobile,
        message: `Hi ${director.firstName}, ${heading}: ${lines}.`,
      });
      result.directorSmsSent++;
    } catch (err) {
      result.errors.push(
        `SMS to ${director.firstName}: ${err instanceof Error ? err.message : "failed"}`
      );
    }
  }

  return result;
}
