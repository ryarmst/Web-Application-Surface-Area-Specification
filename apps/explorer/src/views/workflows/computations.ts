import { registries } from "@wasms/core";

/** One argument of a function. */
export interface Argument {
  name: string;
  required?: boolean;
  /** The values it accepts, when there are only a few. */
  options?: string[];
  /** What the function uses when the argument is not set. */
  otherwise?: string;
  kind?: "number" | "integer";
}

interface Computation {
  label: string;
  args: Argument[];
}

const ENCODING: Argument = { name: "encoding", options: ["hex", "base64", "base64url"], otherwise: "hex" };
const INPUT: Argument = { name: "input", required: true };

/** The functions a computation block offers (registry/computed-functions.json), the value it works on first. */
export const COMPUTATIONS: Record<string, Computation> = {
  extract: { label: "Extract part of a value", args: [{ name: "from", required: true }, { name: "path" }, { name: "regex" }, { name: "type", options: ["header", "json-pointer", "xpath"], otherwise: "automatic" }] },
  replace: { label: "Replace text", args: [INPUT, { name: "regex", required: true }, { name: "with", otherwise: "nothing" }] },
  add: { label: "Add to a number", args: [{ name: "value", required: true, kind: "number" }, { name: "by", otherwise: "1", kind: "number" }] },
  base64: { label: "Encode as Base64", args: [INPUT, { name: "variant", options: ["standard", "url"], otherwise: "standard" }] },
  "base64-decode": { label: "Decode Base64", args: [INPUT] },
  "url-encode": { label: "URL-encode", args: [INPUT] },
  "url-decode": { label: "URL-decode", args: [INPUT] },
  sha256: { label: "Hash with SHA-256", args: [INPUT, ENCODING] },
  hmac: { label: "Sign with HMAC", args: [{ name: "message", required: true }, { name: "key", required: true }, { name: "algorithm", options: ["sha256", "sha1", "sha512"], otherwise: "sha256" }, ENCODING] },
  now: { label: "Current time", args: [{ name: "format", options: ["unix", "unix-ms", "iso8601"], otherwise: "unix" }] },
  uuid: { label: "Random UUID", args: [] },
  random: { label: "Random text", args: [{ name: "length", otherwise: "16", kind: "integer" }, { name: "alphabet", options: ["alnum", "hex", "digits"], otherwise: "alnum" }] },
};

const entryOf = (fn: string) => (registries["computed-functions"]!.entries as unknown as Array<{ term: string; description: string; parameters?: Record<string, string> }>).find((e) => e.term === fn);

export const labelOf = (fn: string): string => COMPUTATIONS[fn]?.label ?? fn;
export const describeFunction = (fn: string): string => entryOf(fn)?.description ?? "Provided by the engine that runs the Workflow.";
export const describeArgument = (fn: string, name: string): string | undefined => entryOf(fn)?.parameters?.[name];
