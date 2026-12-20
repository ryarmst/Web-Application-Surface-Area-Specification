// HAR 1.2 (http://www.softwareishard.com/blog/har-12-spec/): the format browsers,
// Burp, ZAP, Caido and mitmproxy export. Entries are returned as they are, so
// evidence is stored as captured (ADR 0022).
import type { HarEntry } from "@wasms/core";

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportError";
  }
}

/** The entries of a HAR file. Entries without a request method and URL are refused. */
export function parseHar(text: string): HarEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    throw new ImportError(`not a HAR file: ${(err as Error).message}`);
  }
  const entries = (parsed as { log?: { entries?: unknown } })?.log?.entries;
  if (!Array.isArray(entries)) throw new ImportError("not a HAR file: log.entries is missing");
  entries.forEach((e, i) => {
    const request = (e as HarEntry | undefined)?.request;
    if (!request || typeof request.method !== "string" || typeof request.url !== "string") throw new ImportError(`HAR entry ${i} has no request method and URL`);
    request.headers ??= [];
    const response = (e as HarEntry).response;
    if (response) response.headers ??= [];
  });
  return entries as HarEntry[];
}
