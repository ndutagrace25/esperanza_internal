import { env } from "../config/env.js";

// Reads Esperanza's share of Simaxis revenue from the Simaxis partner API.
// The key stays on this server; the browser only ever talks to our own API.

const BASE_URL = env.SIMAXIS_API_URL.replace(/\/+$/, "");
const TIMEOUT_MS = 25000;

export type SimaxisSummary = {
  currency: string;
  share_percent: number;
  earning_since: string;
  total_earned: number;
  total_paid: number;
  /** Earned minus paid to date; negative if paid in advance */
  pending_balance: number;
  as_of: string;
};

export type SimaxisEarnings = {
  currency: string;
  group: "daily" | "monthly";
  from: string;
  to: string;
  total_earned: number;
  /** Periods without sales are left out */
  earnings: { period: string; earned: number }[];
};

export type SimaxisPayments = {
  currency: string;
  payments: {
    id: string;
    payment_date: string;
    amount: number;
    payment_mode: string;
    reference: string | null;
    status: "paid" | "voided";
    voided_at: string | null;
  }[];
  total: number;
  page: number;
  limit: number;
};

type Params = Record<string, string | undefined>;

/** An error whose message can be shown to the director. */
export class SimaxisError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

async function get<T>(path: string, params: Params = {}): Promise<T> {
  if (!BASE_URL || !env.SIMAXIS_API_KEY) {
    throw new SimaxisError(
      "Simaxis is not configured: set SIMAXIS_API_URL and SIMAXIS_API_KEY on the server",
      503
    );
  }

  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value) query.set(name, value);
  }

  let response: Response;
  let body: unknown;
  try {
    response = await fetch(
      `${BASE_URL}/partner/esperanza/v1${path}?${query.toString()}`,
      {
        headers: { "X-API-Key": env.SIMAXIS_API_KEY },
        // Never carry the key along to another address
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    );
    body = await response.json();
  } catch (error) {
    console.error(`Simaxis request failed (${path}):`, error);
    throw new SimaxisError(
      "Could not reach Simaxis. Please try again in a moment.",
      502
    );
  }

  if (response.ok) return body as T;

  console.error(`Simaxis answered ${response.status} (${path}):`, body);
  if (response.status === 400) {
    const message = (body as { message?: string } | null)?.message;
    throw new SimaxisError(message || "Invalid request", 400);
  }
  if (response.status === 429) {
    throw new SimaxisError(
      "Too many requests to Simaxis. Please try again in a minute.",
      429
    );
  }
  // Not passed on as 401: the frontend would log the director out
  if (response.status === 401) {
    throw new SimaxisError(
      "Simaxis rejected our API key. Check SIMAXIS_API_KEY on the server.",
      502
    );
  }
  throw new SimaxisError(
    "Simaxis had a problem. Please try again later.",
    502
  );
}

export const getSummary = () => get<SimaxisSummary>("/summary");

export const getEarnings = (params: {
  group: string | undefined;
  from: string | undefined;
  to: string | undefined;
}) => get<SimaxisEarnings>("/earnings", params);

export const getPayments = (params: { page: string; limit: string }) =>
  get<SimaxisPayments>("/payments", params);

export type SimaxisDay = {
  /** YYYY-MM-DD, in Nairobi time */
  date: string;
  earned: number;
  paid: number;
};

export type SimaxisByDay = { summary: SimaxisSummary; days: SimaxisDay[] };

/** Every payment to us that still counts (voided ones left out). */
async function getAllPayments(): Promise<SimaxisPayments["payments"]> {
  const limit = 100;
  const all: SimaxisPayments["payments"] = [];
  for (let page = 1; ; page++) {
    const result = await getPayments({
      page: String(page),
      limit: String(limit),
    });
    all.push(...result.payments);
    if (result.payments.length === 0 || page * limit >= result.total) break;
  }
  return all.filter((payment) => payment.status !== "voided");
}

/** Earnings and payments per day since the start, for business analytics. */
export async function getByDay(): Promise<SimaxisByDay> {
  const summary = await getSummary();
  const start = summary.earning_since.slice(0, 10);
  const today = summary.as_of.slice(0, 10);

  // Daily earnings can only be asked for up to 366 days at a time
  const requests: Promise<SimaxisEarnings>[] = [];
  const lastYear = Number(today.slice(0, 4));
  for (let year = Number(start.slice(0, 4)); year <= lastYear; year++) {
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    requests.push(
      getEarnings({
        group: "daily",
        from: from > start ? from : start,
        to: to < today ? to : today,
      })
    );
  }
  const [payments, ...years] = await Promise.all([
    getAllPayments(),
    ...requests,
  ]);

  const days = new Map<string, SimaxisDay>();
  const day = (date: string): SimaxisDay => {
    const entry = days.get(date) ?? { date, earned: 0, paid: 0 };
    days.set(date, entry);
    return entry;
  };
  for (const { earnings } of years) {
    for (const e of earnings) day(e.period).earned += e.earned;
  }
  for (const p of payments) {
    day(p.payment_date.slice(0, 10)).paid += Number(p.amount);
  }
  return {
    summary,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}
