import type { Doc } from "../model/edit";

/**
 * A copy of an object with one member set, or removed when the value is empty
 * (undefined, "" or []). Every other member is kept, including ones the forms do not know.
 */
export const patchOf = (obj: Doc, key: string, value: unknown): Doc => {
  const next = { ...obj };
  if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) delete next[key];
  else next[key] = value;
  return next;
};

/** Who an intended-access rule is about: a Role, anyone, or anyone who is signed in. */
export function whoOf(rule: Doc): { kind: "role" | "anyone" | "authenticated"; roleRef?: string } {
  const who = (rule.who as Doc | undefined) ?? {};
  if (who.anyone === true) return { kind: "anyone" };
  if (who.authenticated === true) return { kind: "authenticated" };
  return { kind: "role", ...(typeof who.roleRef === "string" ? { roleRef: who.roleRef } : {}) };
}

/** Whether an intended-access rule says who it is about, so that it can be saved. */
export const completeRule = (rule: Doc): boolean => {
  const who = whoOf(rule);
  return who.kind !== "role" || who.roleRef !== undefined;
};
