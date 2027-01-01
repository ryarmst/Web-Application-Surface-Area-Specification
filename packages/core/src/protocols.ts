// What the tools know of a protocol from registry/protocols.json (docs/protocols.md).
// A custom protocol (x-…) has no entry.
import { PROTOCOL_REGISTRY, PROTOCOLS, TRANSPORTS, type ProtocolInfo, type RegisteredProtocol } from "./generated/protocols.js";
import type { Interaction, Interface } from "./types.js";

export { PROTOCOL_REGISTRY, PROTOCOLS, TRANSPORTS };
export type { LabelPart, ProtocolInfo, ProtocolStyle, RegisteredProtocol, RegisteredTransport, SignaturePart, SignatureRule } from "./generated/protocols.js";

/** The name of a custom protocol, as schemas/protocols/protocol.json has it. */
export const CUSTOM_PROTOCOL = /^x-[a-z0-9-]+$/;

/** The registry entry of a protocol; undefined for a custom one. */
export const protocolInfo = (protocol: string): ProtocolInfo | undefined =>
  Object.hasOwn(PROTOCOL_REGISTRY, protocol) ? PROTOCOL_REGISTRY[protocol as RegisteredProtocol] : undefined;

/** Whether a string is a registered protocol or a well-formed custom one. */
export const isProtocolName = (name: string): boolean => !!protocolInfo(name) || CUSTOM_PROTOCOL.test(name);

/**
 * How the messages of an Interaction travel: what its representation says (GraphQL has a
 * `transport` for each operation), else what its Interface says, else the default of its protocol.
 * Undefined for a custom protocol on an Interface that names no transport.
 */
export function transportOf(interaction: Pick<Interaction, "protocol" | "representation">, iface?: Pick<Interface, "transport">): string | undefined {
  const own = (interaction.representation as { transport?: unknown } | undefined)?.transport;
  const info = protocolInfo(interaction.protocol);
  if (info && typeof own === "string") return own;
  return iface?.transport ?? info?.transport;
}

/** Whether an Interaction is a request that the Application sends, which no tool may send. */
export const isOutbound = (interaction: Pick<Interaction, "direction">): boolean => interaction.direction === "outbound";

/** The protocols that a request is rendered for. */
export const SENDABLE_PROTOCOLS: readonly RegisteredProtocol[] = PROTOCOLS.filter((p) => PROTOCOL_REGISTRY[p].sendable);

/**
 * The parameters an Interaction declares, from the members its protocol's entry names.
 * A custom protocol keeps them in `representation.parameters`.
 */
export function declaredParameters<P = { name: string }>(interaction: Pick<Interaction, "protocol" | "representation">): P[] {
  const rep = interaction.representation as Record<string, unknown>;
  const members = protocolInfo(interaction.protocol)?.parameters.map((p) => p.member) ?? ["parameters"];
  return members.flatMap((m) => (Array.isArray(rep[m]) ? (rep[m] as P[]) : []));
}
