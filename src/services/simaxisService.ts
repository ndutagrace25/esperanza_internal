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
