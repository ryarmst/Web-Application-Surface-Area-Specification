import { registries } from "./generated/registries.js";
import type { ObjectType } from "./types.js";

export interface ObjectTypeInfo {
  type: ObjectType;
  prefix: string;
  schema?: string;
  exportPath?: string;
  parentRef?: string;
  nested?: boolean;
}

export const OBJECT_TYPES: ObjectTypeInfo[] = (registries["object-types"]?.entries ?? []) as unknown as ObjectTypeInfo[];

const byType = new Map(OBJECT_TYPES.map((t) => [t.type, t]));
const byPrefix = new Map(OBJECT_TYPES.map((t) => [t.prefix, t]));

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID_PATTERN = /^([a-z]{2,5})_([0-9A-HJKMNP-TV-Z]{26})$/;

export function objectTypeInfo(type: ObjectType): ObjectTypeInfo {
  const info = byType.get(type);
  if (!info) throw new Error(`Unknown object type: ${type}`);
  return info;
}

/** A new ULID (26 Crockford base32 characters: 48-bit time + 80 random bits). */
export function ulid(time: number = Date.now(), random?: Uint8Array): string {
  let out = "";
  let t = time;
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[t % 32] + out;
    t = Math.floor(t / 32);
  }
  const bytes = random ?? globalThis.crypto.getRandomValues(new Uint8Array(10));
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.slice(0, 26);
}

/** A new type-prefixed identifier, e.g. newId("interaction") -> "int_01J…". */
export function newId(type: ObjectType, time?: number, random?: Uint8Array): string {
  return `${objectTypeInfo(type).prefix}_${ulid(time, random)}`;
}

/** The object type an identifier names, or undefined when it is not a WASMS id. */
export function typeOfId(id: string): ObjectType | undefined {
  const match = ID_PATTERN.exec(id);
  return match ? byPrefix.get(match[1]!)?.type : undefined;
}

export function isId(id: unknown, type?: ObjectType): id is string {
  if (typeof id !== "string") return false;
  const t = typeOfId(id);
  return t !== undefined && (type === undefined || t === type);
}

/** Creation time encoded in a ULID-based identifier. */
export function idTime(id: string): number | undefined {
  const match = ID_PATTERN.exec(id);
  if (!match) return undefined;
  let t = 0;
  for (const ch of match[2]!.slice(0, 10)) t = t * 32 + CROCKFORD.indexOf(ch);
  return t;
}
