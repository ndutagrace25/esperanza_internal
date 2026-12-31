import type { Request, Response } from "express";
import type { Buffer } from "buffer";
import { Prisma } from "@prisma/client";

/**
 * Wrap a controller action: business-rule errors come back as 400 with their message,
 * database errors as a generic 500 so internals are not shown to the user.
 */
export function handle(
  action: (req: Request, res: Response) => Promise<void>
): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    try {
      await action(req, res);
    } catch (error) {
      console.error(`Error on ${req.method} ${req.originalUrl}:`, error);
      const isDatabaseError =
        error instanceof Prisma.PrismaClientKnownRequestError ||
        error instanceof Prisma.PrismaClientUnknownRequestError ||
        error instanceof Prisma.PrismaClientValidationError ||
        error instanceof Prisma.PrismaClientInitializationError;
      if (isDatabaseError || !(error instanceof Error)) {
        res.status(500).json({ error: "Something went wrong. Please try again." });
        return;
      }
      res
        .status(error.message.endsWith("not found") ? 404 : 400)
        .json({ error: error.message });
    }
  };
}

export function sendPdf(res: Response, pdf: Buffer, filename: string): void {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Content-Length", pdf.length.toString());
  res.send(pdf);
}
