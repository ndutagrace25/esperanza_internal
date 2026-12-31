import { PAYMENT_DETAILS } from "../config/company.js";
import { prisma } from "../lib/prisma.js";
import { cleanText } from "../utils/salesDocuments.js";
import { isAdvantaSuccess, toValidKenyanMobile } from "./bulkSmsService.js";
import {
  clientDomainInclude,
  withDaysLeft,
  type ClientDomainWithDays,
} from "./clientDomainService.js";
import { sendSingleSms } from "./smsService.js";
import { createLog } from "./systemLogService.js";

/** Renewal SMS to the client. Only ever sent by a director, who sets the amount. */

const MAX_MESSAGE_LENGTH = 480;
const MAX_AMOUNT = 99_999_999;

/** Where the amount goes in the draft, until the director enters it */
const AMOUNT_PLACEHOLDER = "[amount]";

export type ClientDomainSms = {
  mobile?: unknown;
  amount?: unknown;
  message?: unknown;
};

async function getDomain(id: string): Promise<ClientDomainWithDays> {
  const domain = await prisma.clientDomain.findUnique({
    where: { id },
    include: clientDomainInclude,
  });
  if (!domain) {
    throw new Error("Domain not found");
  }
  return withDaysLeft(domain);
}

function describeExpiry({ renewalDate, daysLeft }: ClientDomainWithDays) {
  if (daysLeft === 0) return "expires today";
  const date = renewalDate.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return daysLeft < 0 ? `expired on ${date}` : `expires on ${date}`;
}

/** Suggested phone and message, for the director to complete and check */
export async function getDraft(id: string) {
  const domain = await getDomain(id);
  const { client } = domain;
  const name = client.contactPerson?.trim() || client.companyName;
  return {
    mobile: client.phone?.trim() || client.alternatePhone?.trim() || "",
    amountPlaceholder: AMOUNT_PLACEHOLDER,
    message:
      `Dear ${name}, your domain ${domain.domainName} ${describeExpiry(domain)}. ` +
      `Please pay KES ${AMOUNT_PLACEHOLDER} to renew it.\n${PAYMENT_DETAILS}`,
  };
}

export async function send(
  id: string,
  data: ClientDomainSms,
  performedBy?: string
) {
  const domain = await getDomain(id);
  const mobile = toValidKenyanMobile(cleanText(data.mobile) ?? "");
  if (!mobile) {
    throw new Error("Enter a valid Kenyan mobile number, such as 0712345678");
  }
  const amount = Math.round(Number(data.amount) * 100) / 100;
  if (!(amount > 0 && amount <= MAX_AMOUNT)) {
    throw new Error("Enter the amount the client needs to pay");
  }
  const message = cleanText(data.message);
  if (!message) {
    throw new Error("Write the message to send");
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new Error(
      `The message is too long. Keep it under ${MAX_MESSAGE_LENGTH} characters.`
    );
  }
  // The client must be told which domain, and the same amount we record
  if (!message.toLowerCase().includes(domain.domainName)) {
    throw new Error(`The message must mention ${domain.domainName}`);
  }
  const numbers = message.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(\.\d+)?/g);
  if (
    message.includes(AMOUNT_PLACEHOLDER) ||
    !numbers?.some((n) => Number(n) === amount)
  ) {
    throw new Error("The message must show the amount you entered");
  }

  let response;
  try {
    response = (await sendSingleSms({ mobile, message })).responses?.[0];
  } catch (error) {
    console.error(`Domain SMS for ${domain.domainName} failed:`, error);
    throw new Error("The SMS could not be sent. Please try again.");
  }
  if (!response || !isAdvantaSuccess(response)) {
    throw new Error(
      `The SMS was not sent: ${response?.["response-description"] ?? "no answer from the SMS provider"}`
    );
  }

  // It has gone out, so failing to record it must not look like a failed send
  try {
    await prisma.clientDomain.updateMany({
      // Not if it was renewed in the meantime
      where: { id, renewalDate: domain.renewalDate },
      data: { lastClientSmsAt: new Date(), lastClientSmsAmount: amount },
    });
    await createLog({
      action: "OTHER",
      entityType: "ClientDomain",
      entityId: id,
      performedBy,
      newData: { mobile, amount, message },
      metadata: { operation: "CLIENT_SMS" },
    });
  } catch (error) {
    console.error(`Domain SMS for ${domain.domainName} not recorded:`, error);
  }
  return { mobile };
}
