// Reads SOAP operations from captured HTTP requests (docs/protocols.md, "SOAP"): the operation, and the values in its
// elements and headers. An element with parts of its own is read as an object: attributes under "@name", text under "#text".
import { DOMParser } from "@xmldom/xmldom";
import { headerValue, type CapturedRequest } from "./capture.js";
import type { JsonValue } from "./types.js";

export const SOAP_NAMESPACES = { "1.1": "http://schemas.xmlsoap.org/soap/envelope/", "1.2": "http://www.w3.org/2003/05/soap-envelope" } as const;
const XSI = "http://www.w3.org/2001/XMLSchema-instance";

/** Prefixes that `elementPath` can use without a declaration in `namespaces`. */
export const KNOWN_XML_PREFIXES: Record<string, string> = {
  wsse: "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd",
  wsu: "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd",
  ds: "http://www.w3.org/2000/09/xmldsig#",
  xsi: XSI,
};

export interface SoapPart {
  in: "soap-body" | "soap-header";
  elementPath: string;
  /** The element occurs more than once, and `value` is the list of them. */
  repeatable?: true;
  value: JsonValue;
}

export interface SoapCall {
  soapVersion: "1.1" | "1.2";
  soapAction?: string;
  operation: string;
  namespace: string;
  elementForm?: "unqualified";
  /** The prefixes that the element paths use, apart from the known ones. */
  namespaces: Record<string, string>;
  parts: SoapPart[];
  /**
   * The values at an element path, one per element or attribute found there. An element without children is its text,
   * and its attributes have paths of their own, unless `whole` asks for them in the value, as for repeated elements.
   */
  valuesAt(where: SoapPart["in"], elementPath: string, whole?: boolean): JsonValue[];
}

/** What is used here of an XML element. */
interface XmlElement {
  localName: string | null;
  prefix: string | null;
  namespaceURI: string | null;
  textContent: string | null;
  childNodes: ArrayLike<unknown>;
  attributes: ArrayLike<{ localName: string | null; prefix: string | null; namespaceURI: string | null; name: string; value: string }>;
}

const XMLNS = "http://www.w3.org/2000/xmlns/";
const childrenOf = (e: XmlElement): XmlElement[] => Array.from(e.childNodes as ArrayLike<XmlElement & { nodeType: number }>).filter((n) => n.nodeType === 1);
/** An element's own text. White space between elements is layout. */
const textOf = (e: XmlElement): string => (childrenOf(e).length ? "" : (e.textContent ?? ""));
const isNil = (e: XmlElement) => Array.from(e.attributes).some((a) => a.namespaceURI === XSI && a.localName === "nil" && /^(true|1)$/.test(a.value.trim()));

function parseXml(text: string): XmlElement | undefined {
  let failed = false;
  try {
    const doc = new DOMParser({ onError: (level: string) => void (failed ||= level !== "warning") }).parseFromString(text, "text/xml");
    return failed ? undefined : ((doc.documentElement as unknown as XmlElement | null) ?? undefined);
  } catch {
    return undefined;
  }
}

/** The SOAP operation a request calls; undefined when it calls none. `known` are the prefixes that the model already uses. */
export function readSoap(request: CapturedRequest, known: Record<string, string> = {}): SoapCall | undefined {
  if (request.method.toUpperCase() !== "POST" || !request.body?.includes("Envelope")) return undefined;
  const root = parseXml(request.body);
  const soapVersion = (Object.keys(SOAP_NAMESPACES) as Array<keyof typeof SOAP_NAMESPACES>).find((v) => SOAP_NAMESPACES[v] === root?.namespaceURI);
  if (!root || root.localName !== "Envelope" || !soapVersion) return undefined;
  const envelope = SOAP_NAMESPACES[soapVersion];
  const section = (name: string) => childrenOf(root).find((c) => c.localName === name && c.namespaceURI === envelope);
  const [op] = childrenOf(section("Body") ?? ({ childNodes: [] } as unknown as XmlElement));
  if (!op?.localName || !op.namespaceURI) return undefined;
  const header = section("Header");

  const descendants = (e: XmlElement): XmlElement[] => childrenOf(e).flatMap((c) => [c, ...descendants(c)]);
  const inside = descendants(op);
  const unqualified = inside.some((e) => !e.namespaceURI) && !inside.some((e) => e.namespaceURI === op.namespaceURI);

  // The name of an element or attribute in an element path. The model's own prefix for a namespace comes first.
  const namespaces: Record<string, string> = {};
  const prefixFor = (uri: string, own: string | null): string => {
    const declared = { ...KNOWN_XML_PREFIXES, ...known, ...namespaces };
    const have = Object.keys(declared).find((p) => declared[p] === uri);
    if (have) {
      if (KNOWN_XML_PREFIXES[have] !== uri) namespaces[have] = uri;
      return have;
    }
    let prefix = own && !/^(xml.*|soap(12)?|op)$/i.test(own) && !(own in declared) ? own : "";
    for (let n = 1; !prefix; n++) if (!(`ns${n}` in declared)) prefix = `ns${n}`;
    namespaces[prefix] = uri;
    return prefix;
  };
  const elementName = (e: XmlElement, inHeader: boolean) => {
    const plain = !e.namespaceURI || (!inHeader && !unqualified && e.namespaceURI === op.namespaceURI);
    return plain ? e.localName! : `${prefixFor(e.namespaceURI!, e.prefix)}:${e.localName}`;
  };
  // Declarations, type annotations and what is addressed to the SOAP library say nothing about the operation.
  const attributesOf = (e: XmlElement) =>
    Array.from(e.attributes)
      .filter((a) => a.namespaceURI !== XMLNS && a.name !== "xmlns" && a.namespaceURI !== XSI && a.namespaceURI !== envelope)
      .map((a) => ({ name: a.namespaceURI ? `${prefixFor(a.namespaceURI, a.prefix)}:${a.localName}` : (a.localName ?? a.name), value: a.value }));

  const grouped = (e: XmlElement, inHeader: boolean) => {
    const groups = new Map<string, XmlElement[]>();
    for (const c of childrenOf(e)) {
      const name = elementName(c, inHeader);
      groups.set(name, [...(groups.get(name) ?? []), c]);
    }
    return groups;
  };
  const valueOf = (e: XmlElement, inHeader: boolean): JsonValue => {
    if (isNil(e)) return null;
    const attributes = attributesOf(e);
    const groups = grouped(e, inHeader);
    if (!attributes.length && !groups.size) return textOf(e);
    const out: Record<string, JsonValue> = {};
    for (const a of attributes) out[`@${a.name}`] = a.value;
    for (const [name, list] of groups) out[name] = list.length > 1 ? list.map((c) => valueOf(c, inHeader)) : valueOf(list[0]!, inHeader);
    if (!groups.size && textOf(e)) out["#text"] = textOf(e);
    return out;
  };

  const parts: SoapPart[] = [];
  const read = (e: XmlElement, path: string, where: SoapPart["in"]) => {
    const inHeader = where === "soap-header";
    for (const a of attributesOf(e)) parts.push({ in: where, elementPath: `${path}@${a.name}`, value: a.value });
    for (const [name, list] of grouped(e, inHeader)) {
      const at = `${path}${name}`;
      if (list.length > 1) parts.push({ in: where, elementPath: at, repeatable: true, value: list.map((c) => valueOf(c, inHeader)) });
      else {
        const [c] = list as [XmlElement];
        if (!childrenOf(c).length || isNil(c)) parts.push({ in: where, elementPath: at, value: isNil(c) ? null : textOf(c) });
        read(c, `${at}/`, where);
      }
    }
  };
  if (header) read(header, "", "soap-header");
  // An operation element can hold its one value itself.
  if (!childrenOf(op).length && textOf(op).trim()) parts.push({ in: "soap-body", elementPath: "/", value: textOf(op) });
  read(op, "", "soap-body");

  const contentType = headerValue(request.headers, "content-type") ?? "";
  const action = soapVersion === "1.1" ? headerValue(request.headers, "soapaction") : /\baction="?([^";]*)"?/i.exec(contentType)?.[1];
  return {
    soapVersion,
    ...(action !== undefined ? { soapAction: action.trim().replace(/^"(.*)"$/, "$1") } : {}),
    operation: op.localName,
    namespace: op.namespaceURI,
    ...(unqualified ? { elementForm: "unqualified" as const } : {}),
    namespaces,
    parts,
    valuesAt(where, elementPath, whole = false) {
      const inHeader = where === "soap-header";
      const start = inHeader ? header : op;
      const steps = elementPath.split("/").filter(Boolean);
      if (!start) return [];
      if (!steps.length) return [textOf(start)];
      let at: XmlElement[] = [start];
      for (const [i, step] of steps.entries()) {
        if (step.startsWith("@")) return i === steps.length - 1 ? at.flatMap((e) => attributesOf(e).filter((a) => `@${a.name}` === step).map((a) => a.value)) : [];
        at = at.flatMap((e) => childrenOf(e).filter((c) => elementName(c, inHeader) === step));
      }
      return at.map((e) => (isNil(e) ? null : !whole && !childrenOf(e).length ? textOf(e) : valueOf(e, inHeader)));
    },
  };
}
