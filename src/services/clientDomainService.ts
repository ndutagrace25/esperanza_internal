import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { cleanText } from "../utils/salesDocuments.js";
import { createLog } from "./systemLogService.js";

/** Domains we look after for clients, and when each must be renewed. */

/** From this many days before the renewal date, a domain counts as due */
export const DUE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Africa/Nairobi is UTC+3 all year (no daylight saving). */
const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;

export type ClientDomainStatus = "DUE" | "EXPIRED";

export type ClientDomainData = {
  clientId?: unknown;
  domainName?: unknown;
  /** YYYY-MM-DD */
  renewalDate?: unknown;
};

export type ClientDomainFilter = {
  search?: string | undefined;
  /** DUE = within DUE_DAYS, today included; EXPIRED = renewal date has passed */
  status?: ClientDomainStatus | undefined;
};

export const clientDomainInclude = {
  client: {
    select: {
      id: true,
      companyName: true,
      contactPerson: true,
      phone: true,
      alternatePhone: true,
      status: true,
    },
  },
} satisfies Prisma.ClientDomainInclude;

type ClientDomainRow = Prisma.ClientDomainGetPayload<{
  include: typeof clientDomainInclude;
}>;
export type ClientDomainWithDays = ClientDomainRow & {
  /** Negative once the renewal date has passed */
  daysLeft: number;
};

/** Today in Nairobi, as midnight UTC like the stored renewal dates */
export function nairobiToday(now: Date = new Date()): Date {
  return new Date(
    Math.floor((now.getTime() + NAIROBI_OFFSET_MS) / DAY_MS) * DAY_MS
  );
}

export function withDaysLeft(
  row: ClientDomainRow,
  today: Date = nairobiToday()
): ClientDomainWithDays {
  return {
    ...row,
    daysLeft: Math.round((row.renewalDate.getTime() - today.getTime()) / DAY_MS),
  };
}

/** "https://www.Example.co.ke/" is saved as "example.co.ke" */
function parseDomainName(value: unknown): string {
  const name = (cleanText(value) ?? "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .replace(/\.$/, "");
  if (!name) {
    throw new Error("Domain name is required");
  }
  const label = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
  if (name.length > 253 || !new RegExp(`^(${label}\\.)+${label}$`).test(name)) {
    throw new Error("Enter a valid domain name, for example example.co.ke");
  }
  return name;
}

function parseRenewalDate(value: unknown): Date {
  const text = cleanText(value);
  if (!text) {
    throw new Error("Renewal date is required");
  }
  const date = new Date(`${text}T00:00:00.000Z`);
  // The second check refuses dates such as 31 February
  if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new Error("Invalid renewal date");
  }
  return date;
}

async function parseClientId(value: unknown): Promise<string> {
  const id = cleanText(value);
  if (!id || !(await prisma.client.findUnique({ where: { id } }))) {
    throw new Error("Select a client");
  }
  return id;
}

/** Turn the database's duplicate error into one the user can act on. */
async function saveUnique<T>(domainName: string, save: () => Promise<T>) {
  try {
    return await save();
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new Error(`${domainName} is already on the list`);
    }
    throw error;
  }
}

function buildWhere({
  search,
  status,
}: ClientDomainFilter): Prisma.ClientDomainWhereInput {
  const today = nairobiToday();
  const contains = search && { contains: search, mode: "insensitive" as const };
  return {
    ...(contains && {
      OR: [{ domainName: contains }, { client: { companyName: contains } }],
    }),
    ...(status === "EXPIRED" && { renewalDate: { lt: today } }),
    ...(status === "DUE" && {
      renewalDate: {
        gte: today,
        lte: new Date(today.getTime() + DUE_DAYS * DAY_MS),
      },
    }),
  };
}

/** Soonest to expire first, so overdue ones are at the very top */
const orderBy = [
  { renewalDate: "asc" },
  { domainName: "asc" },
] satisfies Prisma.ClientDomainOrderByWithRelationInput[];

export async function findAll(
  options: ClientDomainFilter & { page: number; limit: number }
) {
  const { page, limit, ...filter } = options;
  const where = buildWhere(filter);
  const [total, rows] = await Promise.all([
    prisma.clientDomain.count({ where }),
    prisma.clientDomain.findMany({
      where,
      include: clientDomainInclude,
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    data: rows.map((row) => withDaysLeft(row)),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

/** The whole list for downloads, in the same order as the page */
export async function findForExport(
  filter: ClientDomainFilter
): Promise<ClientDomainWithDays[]> {
  const rows = await prisma.clientDomain.findMany({
    where: buildWhere(filter),
    include: clientDomainInclude,
    orderBy,
  });
  return rows.map((row) => withDaysLeft(row));
}

export async function create(data: ClientDomainData, performedBy?: string) {
  const clientId = await parseClientId(data.clientId);
  const domainName = parseDomainName(data.domainName);
  const renewalDate = parseRenewalDate(data.renewalDate);
  const domain = await saveUnique(domainName, () =>
    prisma.clientDomain.create({
      data: { clientId, domainName, renewalDate },
      include: clientDomainInclude,
    })
  );
  await createLog({
    action: "CREATE",
    entityType: "ClientDomain",
    entityId: domain.id,
    performedBy,
    newData: domain,
  });
  return withDaysLeft(domain);
}

export async function update(
  id: string,
  data: ClientDomainData,
  performedBy?: string
) {
  const existing = await prisma.clientDomain.findUnique({
    where: { id },
    include: clientDomainInclude,
  });
  if (!existing) {
    throw new Error("Domain not found");
  }
  const clientId = await parseClientId(data.clientId);
  const domainName = parseDomainName(data.domainName);
  const renewalDate = parseRenewalDate(data.renewalDate);
  const dateChanged = renewalDate.getTime() !== existing.renewalDate.getTime();
  const domain = await saveUnique(domainName, () =>
    prisma.clientDomain.update({
      where: { id },
      data: {
        clientId,
        domainName,
        renewalDate,
        // Renewed: reminders start again for the new date
        ...(dateChanged && {
          lastReminderStage: null,
          lastClientSmsAt: null,
          lastClientSmsAmount: null,
        }),
      },
      include: clientDomainInclude,
    })
  );
  await createLog({
    action: "UPDATE",
    entityType: "ClientDomain",
    entityId: id,
    performedBy,
    oldData: existing,
    newData: domain,
  });
  return withDaysLeft(domain);
}

/** "in 5 days", "today", "3 days ago" */
export function describeDaysLeft(daysLeft: number): string {
  const days = Math.abs(daysLeft);
  if (days === 0) return "today";
  const count = `${days} ${days === 1 ? "day" : "days"}`;
  return daysLeft > 0 ? `in ${count}` : `${count} ago`;
}
