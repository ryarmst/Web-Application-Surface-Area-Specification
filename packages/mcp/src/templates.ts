// A short, valid example of each type and protocol, as propose_changes takes it
// (describe_type shows them). Together they are one small consistent model, which
// the tests write to an empty application.
import type { ChangeRequest } from "./propose.js";

export const TEMPLATES: Record<string, ChangeRequest> = {
  targetScope: { action: "create", type: "targetScope", id: "new:host", document: { name: "API", baseUrl: "https://api.example.test", urlRegex: "^https://api\\.example\\.test/" } },
  authScheme: {
    action: "create",
    type: "authScheme",
    id: "new:cookie",
    document: { name: "Session cookie", type: "session-cookie", sessionIdentifiers: [{ location: "cookie", name: "sid" }], unauthenticatedSignature: [{ condition: "$statusCode == 401" }] },
  },
  interface: { action: "create", type: "interface", id: "new:api", document: { name: "Shop API", targetScopeRef: "new:host", protocol: "rest", authSchemeRefs: ["new:cookie"], applicableStateRefs: ["new:alice"] } },
  role: { action: "create", type: "role", id: "new:customer", document: { name: "Customer", description: "Can see their own orders." } },
  principal: { action: "create", type: "principal", id: "new:alice-user", document: { name: "Alice", username: "alice", roleRefs: ["new:customer"] } },
  state: {
    action: "create",
    type: "state",
    id: "new:alice",
    document: {
      name: "Alice, signed in",
      principalRef: "new:alice-user",
      roleRefs: ["new:customer"],
      authSchemeRef: "new:cookie",
      request: { inputs: [{ location: "cookie", name: "sid", expression: "$secrets.shop/alice-session" }] },
    },
  },
  context: { action: "create", type: "context", id: "new:tenant", document: { name: "Tenant A", dimension: "tenant", value: "a" } },
  shape: { action: "create", type: "shape", id: "new:order-id", document: { name: "Order id", kind: "integer", semantic: "identifier", minimum: 1 } },
  entity: { action: "create", type: "entity", id: "new:order", document: { name: "Order", fields: [{ name: "id", shapeRef: "new:order-id" }] } },
  interaction: {
    action: "create",
    type: "interaction",
    id: "new:get-order",
    document: {
      interfaceRef: "new:api",
      name: "Get order",
      description: "One order by its number.",
      group: "Orders",
      protocol: "rest",
      representation: {
        method: "GET",
        path: "/orders/{orderId}",
        parameters: [
          { name: "orderId", in: "path", presence: "required", shapeRef: "new:order-id" },
          { name: "currency", in: "query", presence: "optional", shape: { kind: "string" } },
        ],
      },
    },
  },
  observation: {
    action: "create",
    type: "observation",
    in: "new:get-order",
    document: { name: "Another customer's order", stateRef: "new:alice", disposition: "allowed", inputs: [{ parameter: "orderId", literal: 42 }], response: { status: 200 } },
  },
  workflow: { action: "create", type: "workflow", id: "new:view", document: { name: "View an order", steps: [{ stepId: "view", interactionRef: "new:get-order", stateRef: "new:alice", bindings: [{ target: "orderId", literal: 41 }] }] } },
  control: { action: "create", type: "control", id: "new:limit", document: { name: "Login rate limit", type: "rate-limiter", appliesTo: { targetScopeRefs: ["new:host"] } } },
  technology: { action: "create", type: "technology", id: "new:express", document: { name: "Express", product: "express", indicators: [{ description: "X-Powered-By: Express", seenAtRef: "new:api" }] } },
  finding: { action: "create", type: "finding", id: "new:finding", document: { name: "Another customer's order is returned", kind: "vulnerability", status: "open", severity: "high", targetRefs: ["new:get-order"], description: "Alice gets order 42, which is not hers." } },
  engagement: { action: "create", type: "engagement", id: "new:test", document: { name: "January test", startsOn: "2027-01-11", outOfScope: [{ groups: ["Payments"], reason: "Not agreed." }] } },
  document: { action: "create", type: "interaction", id: "new:home", document: { interfaceRef: "new:site", name: "Home page", protocol: "document", representation: { method: "GET", path: "/", navigationKind: "page" } } },
  graphql: {
    action: "create",
    type: "interaction",
    id: "new:me",
    document: { interfaceRef: "new:graphql-api", name: "My profile", protocol: "graphql", representation: { path: "/graphql", operationType: "query", operationName: "Me", document: "query Me { me { id email } }" } },
  },
  soap: { action: "create", type: "interaction", id: "new:invoice", document: { interfaceRef: "new:soap-api", name: "Get invoice", protocol: "soap", representation: { path: "/billing", soapVersion: "1.1", namespace: "urn:billing", operation: "GetInvoice", soapAction: "urn:billing/GetInvoice" } } },
  websocket: { action: "create", type: "interaction", id: "new:subscribe", document: { interfaceRef: "new:socket", name: "Subscribe", protocol: "websocket", representation: { path: "/ws", direction: "client-to-server", messageName: "subscribe" } } },
};
