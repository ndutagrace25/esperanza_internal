import express, { type NextFunction, type Request, type Response } from "express";

export const MAX_FILE_MB = 10;

const readBody = express.raw({
  type: ["application/pdf", "image/*", "application/octet-stream"],
  limit: `${MAX_FILE_MB}mb`,
});

/** Reads a file sent as the request body into req.body, as a Buffer. */
export function fileBody(req: Request, res: Response, next: NextFunction): void {
  readBody(req, res, (error?: unknown) => {
    if (!error) {
      next();
      return;
    }
    const tooLarge = (error as { status?: number }).status === 413;
    res.status(tooLarge ? 413 : 400).json({
      error: tooLarge
        ? `The file is larger than ${MAX_FILE_MB} MB`
        : "The file could not be read. Please try again.",
    });
  });
}
