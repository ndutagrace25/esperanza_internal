import type { Buffer } from "buffer";
import { env } from "../config/env.js";

/** Private file storage in a Supabase bucket, through its REST API. */

const BASE_URL = `${env.SUPABASE_URL.replace(/\/+$/, "")}/storage/v1`;
const BUCKET = encodeURIComponent(env.SUPABASE_BUCKET_NAME);

async function request(
  path: string,
  options: { method: string; body?: Buffer | string; contentType?: string },
  failure: string
): Promise<unknown> {
  if (!env.SUPABASE_URL || !env.SUPABASE_KEY || !env.SUPABASE_BUCKET_NAME) {
    throw new Error(
      "File storage is not set up: set SUPABASE_URL, SUPABASE_KEY and SUPABASE_BUCKET_NAME on the server"
    );
  }
  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
        apikey: env.SUPABASE_KEY,
        ...(options.contentType && { "Content-Type": options.contentType }),
      },
      ...(options.body !== undefined && { body: options.body as string | Uint8Array<ArrayBuffer> }),
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      throw new Error(`${response.status} ${await response.text()}`);
    }
    return await response.json();
  } catch (error) {
    console.error(`Storage ${options.method} ${path} failed:`, error);
    throw new Error(failure);
  }
}

export async function uploadFile(
  path: string,
  content: Buffer,
  contentType: string
): Promise<void> {
  await request(
    `/object/${BUCKET}/${path}`,
    { method: "POST", body: content, contentType },
    "The file could not be uploaded. Please try again."
  );
}

export async function deleteFile(path: string): Promise<void> {
  await request(
    `/object/${BUCKET}/${path}`,
    { method: "DELETE" },
    "The file could not be deleted"
  );
}

/** A link that anyone can open, but only until it expires */
export async function createTemporaryUrl(
  path: string,
  expiresInSeconds: number
): Promise<string> {
  const result = (await request(
    `/object/sign/${BUCKET}/${path}`,
    {
      method: "POST",
      body: JSON.stringify({ expiresIn: expiresInSeconds }),
      contentType: "application/json",
    },
    "The file could not be opened. Please try again."
  )) as { signedURL: string };
  return `${BASE_URL}${result.signedURL}`;
}
