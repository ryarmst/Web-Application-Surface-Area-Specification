// HTTP helpers shared by `wasms serve`'s folder and store APIs.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WasmsDocument } from "@wasms/core";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const MAX_BODY = 64 * 1024 * 1024;

export async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "The request is too large.");
    chunks.push(chunk);
  }
  if (!size) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "The request body is not JSON.");
  }
}

/** A save, as the explorer sends it to a folder or a store. The documents are not checked yet. */
export interface SavedChange {
  put: WasmsDocument[];
  delete: string[];
  /** The versions the edits started from, by id (null: absent). */
  base?: Record<string, WasmsDocument | null>;
  message?: string;
}

export function readChange(body: unknown): SavedChange {
  const { put = [], delete: del = [], base, message } = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(put)) throw new HttpError(400, "Expected a list of documents.");
  if (!Array.isArray(del) || del.some((id) => typeof id !== "string")) throw new HttpError(400, "Expected a list of ids.");
  if (base !== undefined && (typeof base !== "object" || !base || Array.isArray(base))) throw new HttpError(400, "Expected the base versions by id.");
  return { put, delete: del, ...(base !== undefined && { base: base as SavedChange["base"] }), ...(typeof message === "string" && { message }) };
}

export function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

/** Starts a Server-Sent Events stream with a keep-alive comment every 25 seconds. */
export function openEvents(res: ServerResponse): void {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Content-Type-Options": "nosniff" });
  res.write(": watching\n\n");
  const beat = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
  res.on("close", () => clearInterval(beat));
}
