import { prisma } from "../lib/prisma.js";
import type { Prisma } from "@prisma/client";
import { createLog } from "./systemLogService.js";

export type CreateClientSubscriptionData = {
  clientId: string;
  code: string;
  apiBaseUrl: string;
  mpesaBaseUrl?: string | null;
  expiryDate: string | Date;
  status?: "active" | "expired" | "suspended" | "cancelled";
};

export type UpdateClientSubscriptionData = Partial<{
  clientId: string;
  code: string;
  apiBaseUrl: string;
  mpesaBaseUrl: string | null;
  expiryDate: string | Date;
  status: "active" | "expired" | "suspended" | "cancelled";
}>;

export type RenewClientSubscriptionData = {
  licenseExpiryDate: string;
};

export type ListClientSubscriptionsOptions = {
  clientId?: string;
  /** Inclusive start date (YYYY-MM-DD) */
  expiryFrom?: string;
  /** Inclusive end date (YYYY-MM-DD) */
  expiryTo?: string;
};

const clientSelect = {
  id: true,
  companyName: true,
  contactPerson: true,
  email: true,
} as const;

function normalizeApiBaseUrl(url: string): string {
  return url.trim().replace(/\/$/, "");
}

/** Empty/blank values clear the M-Pesa base URL. */
function normalizeMpesaBaseUrl(url: string | null | undefined): string | null {
  if (url == null) return null;
  const normalized = normalizeApiBaseUrl(url);
  return normalized || null;
}

function normalizeSubscriptionCode(code: string): string {
  return code.trim().replace(/^\/?company\/update\/?/i, "");
}

/**
 * Licence check-ins and the app's server lookup find a subscription by company
 * code alone, so two subscriptions must never share one. (Ventura numbers
 * companies per database, so two hotels set up in the same month can get the
 * same code.)
 */
async function assertCodeAvailable(code: string, excludeId?: string): Promise<void> {
  if (!code) {
    throw new Error("Subscription company code is required");
  }
  const taken = await prisma.clientSubscription.findFirst({
    where: {
      code: { equals: code, mode: "insensitive" },
      ...(excludeId && { id: { not: excludeId } }),
    },
    select: { client: { select: { companyName: true } } },
  });
  if (taken) {
    throw new Error(
      `Company code ${code} is already used by ${taken.client.companyName}. Each subscription needs its own code.`
    );
  }
}

function buildCompanyUpdateUrl(apiBaseUrl: string, code: string): string {
  const base = normalizeApiBaseUrl(apiBaseUrl);
  const companyCode = normalizeSubscriptionCode(code);
  if (!companyCode) {
    throw new Error("Subscription company code is required");
  }

  const updateSuffix = "/company/update";
  if (base.toLowerCase().endsWith(updateSuffix)) {
    return `${base}/${encodeURIComponent(companyCode)}`;
  }

  return `${base}${updateSuffix}/${encodeURIComponent(companyCode)}`;
}

function parseExpiryDate(value: string | Date): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error("Invalid expiry date");
    }
    return value;
  }

  const trimmed = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Invalid expiry date");
  }
  return parsed;
}

/** YYYY-MM-DD for external license API */
function toLicenseExpiryDateString(value: string | Date): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
  }

  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new Error("Invalid license expiry date");
  }
  return d.toISOString().slice(0, 10);
}

function parseFilterDateStart(dateStr: string): Date {
  const parts = dateStr.trim().split("-").map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (!y || !m || !d) {
    throw new Error("Invalid expiryFrom date");
  }
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

function parseFilterDateEnd(dateStr: string): Date {
  const parts = dateStr.trim().split("-").map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (!y || !m || !d) {
    throw new Error("Invalid expiryTo date");
  }
  return new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
}

type SubscriptionForRenew = {
  apiBaseUrl: string;
  code: string;
};

/**
 * PATCH {apiBaseUrl}/company/update/:code with { licenseExpiryDate }.
 * Open endpoint — no login required.
 */
async function pushLicenseExpiryToClientSystem(
  subscription: SubscriptionForRenew,
  licenseExpiryDate: string | Date
): Promise<void> {
  const updateUrl = buildCompanyUpdateUrl(
    subscription.apiBaseUrl,
    subscription.code
  );
  const licenseDate = toLicenseExpiryDateString(licenseExpiryDate);

  const updateResponse = await fetch(updateUrl, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ licenseExpiryDate: licenseDate }),
  });

  if (!updateResponse.ok) {
    const text = await updateResponse.text();
    throw new Error(
      `Failed to update client system (${updateResponse.status}): ${text || updateResponse.statusText}`
    );
  }
}

export async function findAll(options: ListClientSubscriptionsOptions = {}) {
  const where: Prisma.ClientSubscriptionWhereInput = {};

  const clientId = options.clientId?.trim();
  if (clientId) {
    where.clientId = clientId;
  }

  const expiryFrom = options.expiryFrom?.trim();
  const expiryTo = options.expiryTo?.trim();
  if (expiryFrom || expiryTo) {
    const expiryDate: Prisma.DateTimeFilter = {};
    if (expiryFrom) {
      expiryDate.gte = parseFilterDateStart(expiryFrom);
    }
    if (expiryTo) {
      expiryDate.lte = parseFilterDateEnd(expiryTo);
    }
    where.expiryDate = expiryDate;
  }

  return prisma.clientSubscription.findMany({
    where,
    include: {
      client: { select: clientSelect },
    },
    orderBy: [
      { expiryDate: "asc" },
      { client: { companyName: "asc" } },
    ],
  });
}

export async function findById(id: string) {
  return prisma.clientSubscription.findUnique({
    where: { id },
    include: {
      client: { select: clientSelect },
    },
  });
}

/**
 * Public lookup by company code — returns only the API base URL, M-Pesa base
 * URL and client name. No login required.
 */
export async function findApiBaseUrlByCode(code: string): Promise<{
  apiBaseUrl: string;
  mpesaBaseUrl: string | null;
  clientName: string;
} | null> {
  const normalizedCode = normalizeSubscriptionCode(code);
  if (!normalizedCode) {
    return null;
  }

  const subscription = await prisma.clientSubscription.findFirst({
    where: { code: normalizedCode },
    select: {
      apiBaseUrl: true,
      mpesaBaseUrl: true,
      client: { select: { companyName: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!subscription) {
    return null;
  }

  return {
    apiBaseUrl: subscription.apiBaseUrl,
    mpesaBaseUrl: subscription.mpesaBaseUrl,
    clientName: subscription.client.companyName,
  };
}

/**
 * Ventura systems on the licensing update pick up renewals themselves at their
 * next check-in (POST /api/licence/check-in), and ignore this push. It's kept
 * only for systems not updated yet, so a failed push no longer blocks saving.
 */
async function pushLicenseExpiryBestEffort(
  subscription: { apiBaseUrl: string; code: string },
  licenseExpiryDate: string | Date
) {
  try {
    await pushLicenseExpiryToClientSystem(subscription, licenseExpiryDate);
  } catch (error) {
    console.warn(
      `[Licence] Legacy expiry push to ${subscription.code} failed (licensed systems update on check-in):`,
      error instanceof Error ? error.message : error
    );
  }
}

export async function create(
  data: CreateClientSubscriptionData,
  performedBy?: string
) {
  const client = await prisma.client.findUnique({
    where: { id: data.clientId },
    select: { id: true },
  });
  if (!client) {
    throw new Error("Client not found");
  }

  const code = normalizeSubscriptionCode(data.code);
  const apiBaseUrl = normalizeApiBaseUrl(data.apiBaseUrl);
  await assertCodeAvailable(code);

  await pushLicenseExpiryBestEffort({ apiBaseUrl, code }, data.expiryDate);

  const subscription = await prisma.clientSubscription.create({
    data: {
      clientId: data.clientId,
      code,
      apiBaseUrl,
      mpesaBaseUrl: normalizeMpesaBaseUrl(data.mpesaBaseUrl),
      expiryDate: parseExpiryDate(data.expiryDate),
      status: data.status ?? "active",
    },
    include: {
      client: { select: clientSelect },
    },
  });

  await createLog({
    action: "CREATE",
    entityType: "ClientSubscription",
    entityId: subscription.id,
    ...(performedBy && { performedBy }),
    newData: subscription,
    metadata: JSON.stringify({ clientId: data.clientId }),
  });

  return subscription;
}

export async function update(
  id: string,
  data: UpdateClientSubscriptionData,
  performedBy?: string
) {
  const existing = await prisma.clientSubscription.findUnique({
    where: { id },
  });
  if (!existing) {
    throw new Error("Client subscription not found");
  }

  if (data.clientId && data.clientId !== existing.clientId) {
    const client = await prisma.client.findUnique({
      where: { id: data.clientId },
      select: { id: true },
    });
    if (!client) {
      throw new Error("Client not found");
    }
  }

  const updateData: Prisma.ClientSubscriptionUpdateInput = {};
  if (data.clientId != null) updateData.client = { connect: { id: data.clientId } };
  if (data.code != null) {
    const code = normalizeSubscriptionCode(data.code);
    // Only when it changes, so an existing duplicate can still be edited
    if (code !== existing.code) {
      await assertCodeAvailable(code, id);
      updateData.code = code;
    }
  }
  if (data.apiBaseUrl != null) {
    updateData.apiBaseUrl = normalizeApiBaseUrl(data.apiBaseUrl);
  }
  if (data.mpesaBaseUrl !== undefined) {
    updateData.mpesaBaseUrl = normalizeMpesaBaseUrl(data.mpesaBaseUrl);
  }
  if (data.expiryDate != null) {
    updateData.expiryDate = parseExpiryDate(data.expiryDate);
    // Setting the expiry by hand counts as reviewing a date taken from the hotel
    updateData.expiryAdjustedFrom = null;
    updateData.expiryAdjustedAt = null;
  }
  if (data.status != null) updateData.status = data.status;

  const subscription = await prisma.clientSubscription.update({
    where: { id },
    data: updateData,
    include: {
      client: { select: clientSelect },
    },
  });

  await createLog({
    action: "UPDATE",
    entityType: "ClientSubscription",
    entityId: id,
    ...(performedBy && { performedBy }),
    oldData: existing,
    newData: subscription,
    metadata: JSON.stringify({ clientId: subscription.clientId }),
  });

  return subscription;
}

/**
 * Push license expiry to the client's API, then update local expiryDate.
 */
export async function renew(
  id: string,
  data: RenewClientSubscriptionData,
  performedBy?: string
) {
  const subscription = await prisma.clientSubscription.findUnique({
    where: { id },
    include: {
      client: { select: clientSelect },
    },
  });
  if (!subscription) {
    throw new Error("Client subscription not found");
  }

  await pushLicenseExpiryBestEffort(subscription, data.licenseExpiryDate);

  const newExpiry = parseExpiryDate(data.licenseExpiryDate);

  const updated = await prisma.clientSubscription.update({
    where: { id },
    data: {
      expiryDate: newExpiry,
      status: "active",
      expiryAdjustedFrom: null,
      expiryAdjustedAt: null,
    },
    include: {
      client: { select: clientSelect },
    },
  });

  await createLog({
    action: "UPDATE",
    entityType: "ClientSubscription",
    entityId: id,
    ...(performedBy && { performedBy }),
    oldData: subscription,
    newData: updated,
    metadata: JSON.stringify({
      clientId: subscription.clientId,
      renewed: true,
      licenseExpiryDate: toLicenseExpiryDateString(data.licenseExpiryDate),
    }),
  });

  return updated;
}
