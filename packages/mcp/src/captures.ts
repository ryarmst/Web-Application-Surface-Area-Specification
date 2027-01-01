// Reads captures for ingest_capture. A language model names the file, so nothing outside the one folder may be read:
// no path, and no link that leads out of it.
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { contextName, parseCapture, parseContext, type ImportFormat } from "@wasms/import";
import type { HarEntry } from "@wasms/core";
import { oneLine } from "./text.js";
import { QueryError } from "./tools.js";

/** Longer text does not fit into a string. */
const MAX_BYTES = 500 * 1024 * 1024;

async function readInside(folder: string, name: string): Promise<string | undefined> {
  let file;
  try {
    // A link is not followed, and a pipe is not waited for.
    file = await open(join(folder, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP" || code === "EMLINK") throw new QueryError(`${name} is a link. Only files in the captures folder itself can be read.`);
    throw new QueryError(`${name} cannot be read (${code}).`);
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new QueryError(`${name} is not a file.`);
    if (stat.size > MAX_BYTES) throw new QueryError(`${name} is larger than ${MAX_BYTES / 1024 / 1024} MB. Split the capture.`);
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

export interface Capture {
  entries: HarEntry[];
  format: ImportFormat;
  /** The name of the State that sent each entry, where a file beside the capture says so. */
  states?: Array<string | undefined>;
}

export async function readFrom(folder: string, name: string): Promise<Capture> {
  if (!name || name !== basename(name) || /[\\/\0]/.test(name) || name === "." || name === "..") throw new QueryError("file is the name of a file in the captures folder, without a path.");
  const text = await readInside(folder, name);
  if (text === undefined) {
    const files = (await readdir(folder, { withFileTypes: true })).filter((f) => f.isFile() && /\.(har|xml)$/i.test(f.name)).map((f) => oneLine(f.name));
    throw new QueryError(`There is no ${oneLine(name)} in the captures folder. ${files.length ? `There is: ${files.sort().slice(0, 50).join(", ")}.` : "It holds no .har or .xml file."}`);
  }
  const format: ImportFormat = /^\s*</.test(text.slice(0, 200).replace(/^\uFEFF/, "")) ? "burp" : "har";
  const entries = parseCapture(text, format);
  const beside = format === "har" ? contextName(name) : undefined;
  const context = beside && beside !== name ? await readInside(folder, beside) : undefined;
  return { entries, format, ...(context !== undefined && { states: parseContext(context, beside!) }) };
}
