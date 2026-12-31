import { prisma } from "../lib/prisma.js";
import type { PotentialClientStatus, Prisma } from "@prisma/client";
import { createLog } from "./systemLogService.js";
import cleanPhone from "../utils/cleanPhone.js";
import { cleanText } from "../utils/salesDocuments.js";

export type PotentialClientData = {
  companyName?: string;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  taxId?: string | null;
  notes?: string | null;
};

export type PotentialClientListOptions = {
  page: number;
  limit: number;
  search?: string | undefined;
  status?: PotentialClientStatus | undefined;
};

const include = {
  convertedClient: { select: { id: true, companyName: true } },
  _count: { select: { quotations: true } },
} satisfies Prisma.PotentialClientInclude;

/** Only the fields that were sent; unknown fields are ignored. */
function parseFields(data: PotentialClientData) {
  if (data.companyName !== undefined && !cleanText(data.companyName)) {
    throw new Error("Company name is required");
  }
  return {
    ...(data.companyName !== undefined && {
      companyName: data.companyName.trim(),
    }),
    ...(data.contactPerson !== undefined && {
      contactPerson: cleanText(data.contactPerson),
    }),
    ...(data.email !== undefined && { email: cleanText(data.email) }),
    ...(data.phone !== undefined && { phone: cleanPhone(data.phone) }),
    ...(data.address !== undefined && { address: cleanText(data.address) }),
    ...(data.city !== undefined && { city: cleanText(data.city) }),
    ...(data.taxId !== undefined && { taxId: cleanText(data.taxId) }),
    ...(data.notes !== undefined && { notes: cleanText(data.notes) }),
  };
}

export async function findAll(options: PotentialClientListOptions) {
  const { page, limit, search, status } = options;
  const contains = search && { contains: search, mode: "insensitive" as const };
  const where: Prisma.PotentialClientWhereInput = {
    ...(status && { status }),
    ...(contains && {
      OR: [
        { companyName: contains },
        { contactPerson: contains },
        { email: contains },
        { phone: contains },
      ],
    }),
  };
  const [total, data] = await Promise.all([
    prisma.potentialClient.count({ where }),
    prisma.potentialClient.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return {
    data,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function findById(id: string) {
  return prisma.potentialClient.findUnique({ where: { id }, include });
}

export async function create(data: PotentialClientData, performedBy?: string) {
  const companyName = cleanText(data.companyName);
  if (!companyName) {
    throw new Error("Company name is required");
  }
  const potentialClient = await prisma.potentialClient.create({
    data: {
      ...parseFields(data),
      companyName,
      ...(performedBy && { createdBy: { connect: { id: performedBy } } }),
    },
    include,
  });
  await createLog({
    action: "CREATE",
    entityType: "PotentialClient",
    entityId: potentialClient.id,
    performedBy,
    newData: potentialClient,
  });
  return potentialClient;
}

export async function update(
  id: string,
  data: PotentialClientData,
  performedBy?: string
) {
  const existing = await findById(id);
  if (!existing) {
    throw new Error("Potential client not found");
  }
  if (existing.status === "CONVERTED") {
    throw new Error("Already converted. Edit the details on the Clients page.");
  }
  const potentialClient = await prisma.potentialClient.update({
    where: { id },
    data: parseFields(data),
    include,
  });
  await createLog({
    action: "UPDATE",
    entityType: "PotentialClient",
    entityId: id,
    performedBy,
    oldData: existing,
    newData: potentialClient,
  });
  return potentialClient;
}

/** Archive a lead that went nowhere, or bring an archived one back. */
export async function setArchived(
  id: string,
  archived: boolean,
  performedBy?: string
) {
  const existing = await findById(id);
  if (!existing) {
    throw new Error("Potential client not found");
  }
  if (existing.status === "CONVERTED") {
    throw new Error("A converted client cannot be archived here");
  }
  const potentialClient = await prisma.potentialClient.update({
    where: { id },
    data: { status: archived ? "ARCHIVED" : "ACTIVE" },
    include,
  });
  await createLog({
    action: "UPDATE",
    entityType: "PotentialClient",
    entityId: id,
    performedBy,
    oldData: existing,
    newData: potentialClient,
  });
  return potentialClient;
}

/**
 * Create the real client from a potential client and point its quotations at it.
 * Runs in the caller's transaction so converting a quotation is all-or-nothing.
 */
export async function convertInTransaction(
  tx: Prisma.TransactionClient,
  id: string
) {
  // Row lock: two clicks at once must not create two clients
  await tx.$queryRaw`SELECT "id" FROM "potential_clients" WHERE "id" = ${id} FOR UPDATE`;
  const lead = await tx.potentialClient.findUnique({ where: { id } });
  if (!lead) {
    throw new Error("Potential client not found");
  }
  if (lead.status === "CONVERTED") {
    throw new Error("This potential client has already been converted");
  }
  const client = await tx.client.create({
    data: {
      companyName: lead.companyName,
      contactPerson: lead.contactPerson,
      email: lead.email,
      phone: lead.phone,
      address: lead.address,
      city: lead.city,
      taxId: lead.taxId,
      notes: lead.notes,
    },
  });
  await tx.potentialClient.update({
    where: { id },
    data: {
      status: "CONVERTED",
      convertedClientId: client.id,
      convertedAt: new Date(),
    },
  });
  await tx.quotation.updateMany({
    where: { potentialClientId: id },
    data: { clientId: client.id },
  });
  return client;
}

export async function logConversion(
  potentialClientId: string,
  client: { id: string },
  performedBy?: string
): Promise<void> {
  await createLog({
    action: "CREATE",
    entityType: "Client",
    entityId: client.id,
    performedBy,
    newData: client,
    metadata: { convertedFromPotentialClientId: potentialClientId },
  });
}

export async function convert(id: string, performedBy?: string) {
  const client = await prisma.$transaction((tx) => convertInTransaction(tx, id));
  await logConversion(id, client, performedBy);
  return client;
}
