import type { Request, Response } from "express";
import * as simaxisService from "../services/simaxisService.js";
import { getPagination, getQueryString } from "../utils/query.js";

function handle(load: (req: Request) => Promise<object>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      res.json(await load(req));
    } catch (error) {
      if (error instanceof simaxisService.SimaxisError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      console.error("Error loading Simaxis revenue:", error);
      res.status(500).json({ error: "Failed to load Simaxis revenue" });
    }
  };
}

export const getSummary = handle(() => simaxisService.getSummary());

export const getByDay = handle(() => simaxisService.getByDay());

export const getEarnings = handle((req) =>
  simaxisService.getEarnings({
    group: getQueryString(req, "group"),
    from: getQueryString(req, "from"),
    to: getQueryString(req, "to"),
  })
);

export const getPayments = handle((req) => {
  const { page, limit } = getPagination(req);
  return simaxisService.getPayments({
    page: String(page),
    limit: String(limit),
  });
});
