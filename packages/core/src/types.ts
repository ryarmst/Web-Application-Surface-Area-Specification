// TypeScript view of the WASMS 0.6 schemas.
//
// These types are written by hand, not generated: JSON Schema code generators
// do not handle the schemas' allOf/unevaluatedProperties/oneOf patterns well.
// The schemas stay the contract. `types.fixtures.ts` holds one typed example
// document per type: `tsc -p tsconfig.test.json` (run by `npm test`) checks them
// against these types, and `types.test.ts` validates them against the schemas.

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type Origin = "observed" | "documented" | "inferred" | "manual";

export interface Provenance {
  origin: Origin;
  verified: boolean;
  confidence: number;
  source?: string;
  sourceRef?: string;
  evidence?: string[];
  /** Other sources that recorded the same assertion independently (wasms verify counts them). */
  corroboratedBy?: Corroboration[];
  notes?: string;
  /** Whether a person has looked at the assertion. Absent: nobody has. */
  review?: Review;
}

export interface Review {
  /** `question`: the note asks a person something. `rework`: a person's note says what to change. `accepted`: a person found it correct. */
  state: "question" | "rework" | "accepted";
  note?: string;
}

export interface Corroboration {
  origin: Origin;
  source: string;
  sourceRef?: string;
  evidence?: string[];
}

export interface DocumentBase {
  $schema: string;
  id: string;
  name: string;
  slug?: string;
  description?: string;
  provenance: Provenance;
  tags?: string[];
  extensions?: Record<string, unknown>;
}

export interface Navigation {
  group?: string;
}

export interface ExternalTest {
  system: string;
  id: string;
  url?: string;
  description?: string;
}

export interface InsertionHints {
  reflected?: boolean;
  injectable?: boolean;
  doNotFuzz?: boolean;
  sinks?: Array<{ type: string; context?: string; confidence?: number }>;
  notes?: string;
}

export interface Criterion {
  context?: string;
  condition: string;
  type?: "simple" | "regex" | "jsonpath" | "xpath";
  description?: string;
}

export interface Action {
  name: string;
  type: "end" | "goto" | "retry";
  stepId?: string;
  workflowRef?: string;
  retryAfter?: number;
  retryLimit?: number;
  criteria?: Criterion[];
}

// ----- values -----

export interface ComputedValue {
  fn: string;
  args?: Record<string, { literal: JsonValue } | { expression: string }>;
}

export interface ValueSource {
  literal?: JsonValue;
  expression?: string;
  computed?: ComputedValue;
  roleRelative?: { ownership: "self" | "other" | "any"; entityRef?: string; shapeRef?: string };
  generated?: { strategy?: string; notes?: string };
  fuzz?: { payloadSet?: string; notes?: string };
  external?: { prompt?: string };
  variable?: string;
}

/**
 * The default of a parameter: a value that makes a normal, working request when no Observation
 * supplies one (schemas/meta/value-source.json#/$defs/default). Exactly one member.
 */
export type ParameterDefault = Pick<ValueSource, "literal" | "expression" | "computed" | "roleRelative" | "generated">;

export const PARAMETER_DEFAULT_KEYS = ["literal", "expression", "computed", "roleRelative", "generated"] as const;

export const VALUE_SOURCE_KEYS = [
  "literal",
  "expression",
  "computed",
  "roleRelative",
  "generated",
  "fuzz",
  "external",
  "variable",
] as const;
export type ValueSourceKey = (typeof VALUE_SOURCE_KEYS)[number];

export type InputLocation =
  | "path"
  | "query"
  | "header"
  | "cookie"
  | "body"
  | "variable"
  | "soap-header"
  | "soap-body"
  | "message";

export interface Input extends ValueSource {
  name?: string;
  description?: string;
  parameter?: string;
  location?: InputLocation;
  bodyPath?: string;
  shapeRef?: string;
  shape?: Shape;
  entityRef?: string;
}

export interface Variable extends Omit<ValueSource, "variable"> {
  name: string;
  description?: string;
  shapeRef?: string;
  shape?: Shape;
}

// ----- shapes -----

export type Presence = "required" | "optional" | "nullable" | "empty-allowed" | "valueless";

export interface ShapeRefOrInline {
  shapeRef?: string;
  shape?: Shape;
}

export interface ChildEntry extends ShapeRefOrInline {
  key: string;
  presence?: Presence;
  repeatable?: boolean;
  description?: string;
}

export interface Shape extends Navigation {
  $schema?: string;
  id?: string;
  applicationRef?: string;
  kind: string;
  name?: string;
  slug?: string;
  description?: string;
  semantic?: string;
  tracking?: "essential" | "secret" | "ignore";
  encodings?: Array<string | { encoding: string; settings?: Record<string, unknown> }>;
  examples?: JsonValue[];
  hints?: InsertionHints;
  provenance?: Provenance;
  tags?: string[];
  extensions?: Record<string, unknown>;
  // kind-specific members
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  format?: string;
  minimum?: number;
  maximum?: number;
  version?: number;
  precision?: "date" | "seconds" | "milliseconds";
  algorithms?: string[];
  claims?: Array<{ name: string } & ShapeRefOrInline>;
  contentType?: string;
  maxBytes?: number;
  values?: Array<{ value: JsonValue; description?: string }>;
  properties?: ChildEntry[];
  additionalMembers?: boolean;
  items?: ShapeRefOrInline;
  minItems?: number;
  maxItems?: number;
  fields?: ChildEntry[];
  keyStyle?: string;
  parts?: ChildEntry[];
  partContentTypes?: Record<string, string>;
  separator?: string;
  pairSeparator?: string;
  elementName?: string;
  namespace?: string;
  attributes?: ChildEntry[];
  children?: ChildEntry[];
  textContent?: ShapeRefOrInline;
}

export interface ShapeDocument extends Shape {
  $schema: string;
  id: string;
  applicationRef: string;
  name: string;
  provenance: Provenance;
}

// ----- protocols -----

/** Generated from registry/protocols.json: the registered names, or a custom `x-` name. */
import type { Protocol, Transport } from "./generated/protocols.js";
export type { Protocol, Transport };

export interface HttpParameter extends ShapeRefOrInline {
  name: string;
  /** An `x-` location is carried and never sent. */
  in: "path" | "query" | "header" | "cookie" | "body" | `x-${string}`;
  bodyPath?: string;
  presence?: Presence;
  repeatable?: boolean;
  default?: ParameterDefault;
  semantic?: string;
  entityRef?: string;
  hints?: InsertionHints;
  description?: string;
}

export interface Discriminator {
  in: "query" | "header" | "body";
  nameOrPath: string;
  value: string;
}

export interface RestRepresentation {
  method: string;
  path: string;
  parameters?: HttpParameter[];
  requestContentType?: string;
  responseContentType?: string;
  discriminator?: Discriminator;
  operationId?: string;
}

export interface DocumentRepresentation {
  method: "GET" | "POST";
  path: string;
  navigationKind: "page" | "redirect" | "form-post" | "callback";
  parameters?: HttpParameter[];
  requestContentType?: string;
  responseContentType?: string;
  discriminator?: Discriminator;
  route?: string;
}

export interface GraphqlVariable extends ShapeRefOrInline {
  name: string;
  path?: string;
  presence?: Presence;
  default?: ParameterDefault;
  semantic?: string;
  entityRef?: string;
  hints?: InsertionHints;
  description?: string;
}

export interface GraphqlArgument extends ShapeRefOrInline {
  name: string;
  /** Dotted path of field names (or aliases) from the operation root, e.g. author.books. */
  fieldPath: string;
  argument: string;
  /** JSON Pointer inside an input-object or list literal. */
  valuePath?: string;
  presence?: Presence;
  default?: ParameterDefault;
  semantic?: string;
  entityRef?: string;
  hints?: InsertionHints;
  description?: string;
}

export interface GraphqlRepresentation {
  path: string;
  method?: "POST" | "GET";
  transport?: "http" | "websocket";
  operationType: "query" | "mutation" | "subscription";
  operationName?: string;
  document?: string;
  documentHash?: string;
  persistedQuery?: boolean;
  variables?: GraphqlVariable[];
  arguments?: GraphqlArgument[];
  headers?: HttpParameter[];
  requestContentType?: string;
}

export interface SoapParameter extends ShapeRefOrInline {
  name: string;
  in: "soap-body" | "soap-header" | "http-header";
  elementPath?: string;
  presence?: Presence;
  repeatable?: boolean;
  default?: ParameterDefault;
  semantic?: string;
  entityRef?: string;
  hints?: InsertionHints;
  description?: string;
}

export interface SoapRepresentation {
  path: string;
  soapVersion: "1.1" | "1.2";
  soapAction?: string;
  operation: string;
  namespace: string;
  elementForm?: "qualified" | "unqualified";
  namespaces?: Record<string, string>;
  style?: "document" | "rpc";
  parameters?: SoapParameter[];
  wsdl?: string;
}

export interface WebsocketRepresentation {
  path: string;
  subprotocol?: string;
  direction: "client-to-server" | "server-to-client" | "bidirectional";
  messageName: string;
  contentType?: string;
  discriminator?: { bodyPath: string; value: string };
  parameters?: Array<
    { name: string; bodyPath?: string; presence?: Presence; default?: ParameterDefault; semantic?: string; hints?: InsertionHints; description?: string } & ShapeRefOrInline
  >;
}

export type Representation =
  | RestRepresentation
  | DocumentRepresentation
  | GraphqlRepresentation
  | SoapRepresentation
  | WebsocketRepresentation
  | Record<string, unknown>;

export interface ClientBlock {
  framework?: string;
  contentSecurityPolicy?: string;
  routes?: Array<{ path: string; description?: string; requiresStateRefs?: string[] }>;
  storage?: Array<{ area: string; key: string; shapeRef?: string; semantic?: string; description?: string }>;
  messageListeners?: Array<{ originCheck: "strict" | "wildcard" | "none" | "unknown"; location?: string; description?: string }>;
  sinks?: Array<{ type: string; source?: string; route?: string; description?: string }>;
  bundles?: Array<{ url: string; hash?: string; description?: string }>;
  calls?: Array<{ interfaceRef: string; description?: string }>;
}

// ----- observations -----

export type Disposition =
  | "allowed"
  | "unauthenticated"
  | "denied"
  | "not-found"
  | "invalid"
  | "error"
  | "rate-limited"
  | "redirected"
  | "blocked"
  | "partial"
  | "other";

export interface ResponseBlock {
  status?: number;
  contentType?: string;
  headers?: Array<{ name: string; shapeRef?: string; shape?: Shape; literal?: JsonValue; description?: string }>;
  body?: ShapeRefOrInline;
  redirectLocation?: string;
  signature?: Criterion[];
}

export interface Output extends ShapeRefOrInline {
  name: string;
  description?: string;
  from: { location: "body" | "header" | "cookie" | "status" | "url"; path?: string; name?: string; regex?: string };
  entityRef?: string;
  literal?: JsonValue;
}

/** What an Interaction does (schemas/primitives/effect.json). */
export type Effect =
  | "create"
  | "read"
  | "update"
  | "delete"
  | "search"
  | "side-effect"
  | "authenticate"
  | "deauthenticate"
  | "authorize"
  | "state-change"
  | "other";

export interface Outcome {
  description?: string;
  effect: Effect;
  entityRef?: string;
  shapeRefs?: string[];
  producesState?: string;
  clearsState?: string;
  /** An outbound Interaction: the request the Application sent as a consequence. */
  outboundRef?: string;
}

export interface FieldAccess {
  response?: Array<{ path: string; observed: "present" | "absent"; description?: string }>;
  request?: Array<{ path: string; observed: "accepted" | "ignored" | "rejected"; description?: string }>;
}

export interface EvidenceLink {
  ref: string;
  role?: "first" | "latest" | "representative" | "disposition-change";
  pinned?: boolean;
  description?: string;
}

export interface Observation {
  id: string;
  name?: string;
  description?: string;
  provenance?: Provenance;
  stateRef: string;
  contextRefs?: string[];
  variables?: Variable[];
  inputs?: Input[];
  response?: ResponseBlock;
  outputs?: Output[];
  outcomes?: Outcome[];
  fieldAccess?: FieldAccess;
  disposition?: Disposition;
  controlRef?: string;
  detection?: Detection;
  evidence?: EvidenceLink[];
}

export interface Precondition {
  description?: string;
  statesAnyOf?: string[];
  statesAllOf?: string[];
  rolesAnyOf?: string[];
  contextsAllOf?: string[];
  priorInteractions?: Array<{ interactionRef: string; description?: string }>;
  priorWorkflows?: Array<{ workflowRef: string; description?: string }>;
  otherRequirements?: Record<string, unknown>;
}

// ----- documents -----

export type Application = DocumentBase;

export interface TargetScope extends DocumentBase {
  applicationRef: string;
  urlRegex: string;
  excludes?: string[];
  baseUrl?: string;
  hostname?: string;
  ipAddress?: string;
  port?: number;
  scheme?: "http" | "https" | "ws" | "wss";
  tls?: boolean;
  protocol?: string;
}

export interface Interface extends DocumentBase {
  applicationRef: string;
  targetScopeRef: string;
  protocol: Protocol;
  /** How the messages travel, when it is not the protocol's default. */
  transport?: Transport;
  protocolConfig?: Record<string, unknown>;
  authSchemeRefs?: string[];
  applicableStateRefs?: string[];
  defaultSignatures?: Partial<Record<Disposition, Criterion[]>>;
  client?: ClientBlock;
}

export type Safety = "safe" | "state-changing" | "destructive" | "external-side-effect";

/** Who should be able to use an Interaction (docs/roles-and-principals.md#intended-access). */
export interface AccessRule {
  /** Exactly one member. */
  who: { roleRef?: string; anyone?: true; authenticated?: true };
  access: "allowed" | "denied";
  /** Default `any`. */
  objects?: "own" | "any";
  /** Default `assumed`. */
  basis?: "stated" | "assumed";
  note?: string;
  /** Who wrote the rule, when that differs from the Interaction's provenance. */
  provenance?: Provenance;
}

/** What an Interaction is for, as the modeller states it (docs/protocols.md#operation). */
export interface Operation {
  action: Effect;
  entityRef?: string;
  scope?: "instance" | "collection";
}

export interface Interaction extends DocumentBase, Navigation {
  interfaceRef: string;
  protocol: Protocol;
  representation: Representation;
  /** Default `inbound`. `outbound`: the Application sends the request; tools never send it. */
  direction?: "inbound" | "outbound";
  /** For an outbound Interaction: the inbound Interactions that cause it. */
  triggeredBy?: string[];
  operation?: Operation;
  safety?: Safety;
  doNotFuzz?: boolean;
  intendedAccess?: AccessRule[];
  preconditions?: Precondition;
  observations?: Observation[];
  externalTests?: ExternalTest[];
}

export interface Entity extends DocumentBase {
  applicationRef: string;
  fields?: Array<{ name: string; shapeRef: string; description?: string }>;
  relationships?: Array<{
    name: string;
    entityRef: string;
    cardinality?: "one" | "many" | "zero-or-one" | "zero-or-many";
    description?: string;
  }>;
}

export interface Role extends DocumentBase {
  applicationRef: string;
  entitlements?: string[];
}

export interface Principal extends DocumentBase {
  applicationRef: string;
  username?: string;
  roleRefs?: string[];
  credential?: { type: string; secretRef?: string; description?: string };
  owns?: Array<{ entityRef: string; shapeRef?: string; literal?: JsonValue; description?: string }>;
  attributes?: Record<string, unknown>;
}

export interface Context extends DocumentBase {
  applicationRef: string;
  dimension: string;
  value: string;
}

export interface Binding {
  target: string;
  description?: string;
  literal?: JsonValue;
  expression?: string;
  computed?: ComputedValue;
}

export interface State extends DocumentBase {
  applicationRef: string;
  roleRefs?: string[];
  principalRef?: string;
  authSchemeRef?: string;
  establishedBy?: { workflowRef: string; bindings?: Binding[] };
  session?: {
    expiresAfterSeconds?: number;
    refreshWorkflowRef?: string;
    reauthenticateOn?: Criterion[];
    loggedOutSignature?: Criterion[];
  };
  request?: { inputs?: Input[] };
  attributes?: Record<string, unknown>;
}

export type Rotation = "none" | "on-login" | "per-response" | "periodic";

/** How an automated scan produced an Observation or Finding (docs/findings.md). */
export interface Detection {
  tool: string;
  jobRef?: string;
  testCaseRef?: string;
  interactionRef?: string;
  baseObservationRef?: string;
  stateRef?: string;
  parameter?: string;
  payload?: { set?: string; hash?: string; index?: number; value?: string };
  detectedAt?: string;
}

export interface TokenPlace {
  location: "header" | "cookie" | "query" | "body";
  name: string;
}

export interface AuthScheme extends DocumentBase {
  applicationRef: string;
  type: string;
  sessionIdentifiers?: Array<{
    location: "header" | "cookie" | "query" | "body";
    name: string;
    valuePrefix?: string;
    valuePattern?: string;
    rotation?: Rotation;
    cookie?: { sameSite?: "strict" | "lax" | "none" | "unset"; secure?: boolean; httpOnly?: boolean; domain?: string; path?: string };
  }>;
  companionTokens?: Array<{
    name: string;
    purpose?: "csrf" | "nonce" | "other";
    issuedIn: Output["from"];
    issuedByRefs?: string[];
    sendAs: TokenPlace;
    alsoAcceptedAs?: TokenPlace[];
    boundTo?: "session" | "user" | "action" | "none";
    appliesTo?: "state-changing" | "all";
    rotation?: Rotation;
  }>;
  csrf?: {
    defenses: Array<"synchronizer-token" | "double-submit-cookie" | "custom-header" | "origin-check" | "fetch-metadata" | "same-site-cookie" | "none">;
    requiredHeaders?: Array<{ name: string; value?: string }>;
    rejection?: { signature?: Criterion[]; endsSession?: boolean };
    exemptInteractionRefs?: string[];
    description?: string;
  };
  loginWorkflowRef?: string;
  sessionCheck?: { interactionRef: string; observationRef?: string; successCriteria: Criterion[]; description?: string };
  unauthenticatedSignature?: Criterion[];
  oauth2?: {
    issuer?: string;
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    userinfoEndpoint?: string;
    jwksUri?: string;
    endSessionEndpoint?: string;
    clientId?: string;
    clientType?: "public" | "confidential";
    grantTypes?: string[];
    responseTypes?: string[];
    scopes?: string[];
    pkce?: boolean;
    pkceMethods?: Array<"S256" | "plain">;
    redirectUris?: string[];
    stateParameterUsed?: boolean;
    nonceUsed?: boolean;
  };
}

export interface WorkflowStep {
  stepId: string;
  description?: string;
  interactionRef?: string;
  workflowRef?: string;
  /** Makes the step a computation, whose result is the output `value`. */
  computed?: ComputedValue;
  observationRef?: string;
  stateRef?: string;
  contextRefs?: string[];
  bindings?: Binding[];
  successCriteria?: Criterion[];
  onSuccess?: Action[];
  onFailure?: Action[];
  outputs?: Record<string, string>;
}

export interface Workflow extends DocumentBase, Navigation {
  applicationRef: string;
  standardFlow?: string;
  inputs?: Array<{ name: string; description?: string; required?: boolean } & ShapeRefOrInline>;
  dependsOn?: string[];
  steps: WorkflowStep[];
  teardown?: WorkflowStep[];
  producesStates?: string[];
  outputs?: Record<string, string>;
  onSuccess?: Action[];
  onFailure?: Action[];
  externalTests?: ExternalTest[];
}

export interface Control extends DocumentBase {
  applicationRef: string;
  type: string;
  technologyRef?: string;
  appliesTo: {
    targetScopeRefs?: string[];
    interfaceRefs?: string[];
    interactionRefs?: string[];
    pathPattern?: string;
    methods?: string[];
  };
  exemptions?: Array<{ interactionRef: string; reason?: string; evidence?: string[] }>;
  bypasses?: Array<{ description: string; interactionRef?: string; evidence?: string[] }>;
  blockSignature?: Criterion[];
  rateLimits?: Array<{
    limit: number;
    windowSeconds: number;
    key: "ip" | "principal" | "session" | "parameter" | "global" | "other";
    keyName?: string;
    scopeDescription?: string;
    enforcementSignature?: Criterion[];
    evidence?: string[];
  }>;
  requiredClientTraits?: Array<{ type: string; description?: string; evidence?: string[] }>;
  triggers?: Array<{ class: string; description?: string; evidence?: string[] }>;
}

/** What gave a Technology away, and where it was seen. */
export interface TechnologyIndicator {
  description: string;
  seenAtRef?: string;
  evidence?: string[];
}

/** A product the Application is believed to use. Without `appliesTo`, its reach is not known yet. */
export interface Technology extends DocumentBase {
  applicationRef: string;
  product: string;
  version?: string;
  category?: string;
  indicators?: TechnologyIndicator[];
  appliesTo?: {
    targetScopeRefs?: string[];
    interfaceRefs?: string[];
    interactionRefs?: string[];
    parameters?: Array<{ interactionRef: string; parameter: string }>;
  };
}

export interface Finding extends DocumentBase {
  applicationRef: string;
  kind: "behavior" | "vulnerability";
  code?: string;
  targetRefs: string[];
  evidence?: string[];
  externalKey?: string;
  state?: string;
  status: string;
  severity?: "critical" | "high" | "medium" | "low" | "info";
  classifications?: { cwe?: string[]; owasp?: string[]; asvs?: string[] };
  remediation?: string;
  detection?: Detection;
}

export interface ExchangeTruncation {
  part?: "request-body" | "response-body";
  originalSize?: number;
  originalHash?: string;
}

export interface Exchange {
  $schema: string;
  hash: string;
  entry: HarEntry;
  /** Wire record with the exact bytes (wire/<hex>.json). */
  wireRef?: string;
  batch?: { id: string; strategy: string; size?: number; position?: number; sendSpreadMicros?: number; ttfbSpreadMicros?: number };
  redactions?: Array<{ location: string; name?: string; reason: string }>;
  /** One entry per truncated body. The 0.6.0 single-object form is still valid. */
  truncated?: ExchangeTruncation | ExchangeTruncation[];
  bodyOmitted?: boolean;
  pinned?: boolean;
  source?: string;
  /** Name of the State that sent the request, when the recording says so. Not part of the hash. */
  state?: string;
}

export interface HarHeader {
  name: string;
  value: string;
}

export interface HarEntry {
  startedDateTime?: string;
  time?: number;
  request: {
    method: string;
    url: string;
    httpVersion?: string;
    headers: HarHeader[];
    queryString?: HarHeader[];
    cookies?: HarHeader[];
    postData?: { mimeType?: string; text?: string; params?: Array<{ name: string; value?: string }> };
    [key: string]: unknown;
  };
  response?: {
    status: number;
    statusText?: string;
    httpVersion?: string;
    headers: HarHeader[];
    cookies?: HarHeader[];
    content?: { size?: number; mimeType?: string; text?: string; encoding?: string };
    redirectURL?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** Selects Interactions: one matches when any selector names it. */
export interface ScopeRule {
  targetScopeRefs?: string[];
  interfaceRefs?: string[];
  interactionRefs?: string[];
  groups?: string[];
  urlPattern?: string;
  reason?: string;
}

/** One test of the Application, and what it may cover. */
export interface Engagement extends DocumentBase {
  applicationRef: string;
  startsOn?: string;
  endsOn?: string;
  inScope?: ScopeRule[];
  outOfScope?: ScopeRule[];
}

export type WasmsDocument =
  | Application
  | TargetScope
  | Interface
  | Interaction
  | ShapeDocument
  | Entity
  | State
  | Context
  | Role
  | Principal
  | AuthScheme
  | Workflow
  | Control
  | Technology
  | Finding
  | Engagement;

export type ObjectType =
  | "application"
  | "targetScope"
  | "interface"
  | "interaction"
  | "observation"
  | "shape"
  | "entity"
  | "state"
  | "context"
  | "role"
  | "principal"
  | "authScheme"
  | "workflow"
  | "control"
  | "technology"
  | "finding"
  | "engagement";

/** Exact bytes of an exchange where HAR cannot represent them (schemas/evidence/wire.json). */
export interface WireRecord {
  $schema: string;
  hash: string;
  protocol: "http/1.0" | "http/1.1" | "h2" | "h2c" | "h3" | "websocket";
  /** base64 */
  requestBytes?: string;
  /** base64 */
  responseBytes?: string;
  frames?: Array<{ direction: "sent" | "received"; type: number; flags: number; streamId: number; payload?: string }>;
  connection?: { id?: string; reused?: boolean; remoteAddress?: string; tlsVersion?: string; alpn?: string };
}
