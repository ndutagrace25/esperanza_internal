import type { Request } from "express";

/** Non-empty string query parameter, or undefined. */
export function getQueryString(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** "yes" / "no" for documents with or without a current signed copy */
export function parseSigned(value: string | undefined): boolean | undefined {
  return value === "yes" ? true : value === "no" ? false : undefined;
}

/** page/limit query parameters, clamped to sensible values. */
export function getPagination(req: Request): { page: number; limit: number } {
  const page = parseInt(getQueryString(req, "page") ?? "", 10);
  const limit = parseInt(getQueryString(req, "limit") ?? "", 10);
  return {
    page: page >= 1 ? page : 1,
    limit: limit >= 1 ? Math.min(limit, 100) : 20,
  };
}
