import type { Request, Response } from "express";
import * as analyticsService from "../services/analyticsService.js";

export async function getReport(_req: Request, res: Response): Promise<void> {
  try {
    res.json(await analyticsService.getReport());
  } catch (error) {
    console.error("Error building analytics report:", error);
    res.status(500).json({ error: "Failed to load analytics" });
  }
}
