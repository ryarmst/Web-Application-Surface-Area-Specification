// Typed fixtures: the largest example document of each type, written as a
// typed literal. `tsc -p tsconfig.test.json` checks them against the hand-written
// types (excess-property checks catch fields the types lack), and types.test.ts
// validates them against the schemas. Together they keep types.ts and the
// schemas from drifting apart (ADR 0020). Regenerate when the examples change.
import type { Application, AuthScheme, Context, Control, Engagement, Entity, Exchange, Finding, Interaction, Interface, Principal, Role, ShapeDocument, State, TargetScope, Technology, Workflow } from "./types.js";

// examples/simple-spa/application.json
export const application: Application = {
  "$schema": "https://wasms.dev/schemas/0.6/core/application.json",
  "id": "app_01M8QEDC1N000000000000001N",
  "name": "Acme Store",
  "slug": "acme-store",
  "description": "Online store: a React single-page app served from shop.acme-store.test that calls a JSON API at api.acme-store.test.",
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/simple-spa/target-scopes/tgt_01M8QEDC020000000000000002.json
export const targetScope: TargetScope = {
  "$schema": "https://wasms.dev/schemas/0.6/core/target-scope.json",
  "id": "tgt_01M8QEDC020000000000000002",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "API",
  "description": "JSON API. Tools must not call the payment provider's webhook.",
  "urlRegex": "^https://api\\.acme-store\\.test/",
  "excludes": [
    "^https://api\\.acme-store\\.test/payments/webhook"
  ],
  "baseUrl": "https://api.acme-store.test",
  "scheme": "https",
  "tls": true,
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/simple-spa/interfaces/ifc_01M8QEDC030000000000000003.json
export const interfaceDoc: Interface = {
  "$schema": "https://wasms.dev/schemas/0.6/core/interface.json",
  "id": "ifc_01M8QEDC030000000000000003",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Storefront SPA",
  "description": "React app; all data comes from the API.",
  "targetScopeRef": "tgt_01M8QEDC010000000000000001",
  "protocol": "document",
  "applicableStateRefs": [
    "st_01M8QEDC0B000000000000000B"
  ],
  "client": {
    "framework": "react",
    "contentSecurityPolicy": "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src https://api.acme-store.test",
    "routes": [
      {
        "path": "/",
        "description": "Catalogue."
      },
      {
        "path": "/orders/:orderId",
        "requiresStateRefs": [
          "st_01M8QEDC0C000000000000000C",
          "st_01M8QEDC0D000000000000000D",
          "st_01M8QEDC0E000000000000000E"
        ]
      },
      {
        "path": "/admin",
        "requiresStateRefs": [
          "st_01M8QEDC0E000000000000000E"
        ],
        "description": "Hidden in the menu for customers but the route bundle loads for everyone."
      }
    ],
    "storage": [
      {
        "area": "localStorage",
        "key": "accessToken",
        "shapeRef": "shp_01M8QEDC0M000000000000000M",
        "semantic": "credential",
        "description": "Readable by any script on the origin."
      }
    ],
    "messageListeners": [
      {
        "originCheck": "wildcard",
        "location": "main.4f1c.js: window.addEventListener('message', onEmbedMessage)",
        "description": "Accepts resize messages from any origin."
      }
    ],
    "sinks": [
      {
        "type": "innerHTML",
        "source": "location.hash",
        "route": "/",
        "description": "Search term echoed into the results header."
      }
    ],
    "calls": [
      {
        "interfaceRef": "ifc_01M8QEDC040000000000000004"
      }
    ]
  },
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/oauth-flow/interactions/int_01M8Z5KH0K000000000000000K.json
export const interaction: Interaction = {
  "$schema": "https://wasms.dev/schemas/0.6/core/interaction.json",
  "id": "int_01M8Z5KH0K000000000000000K",
  "interfaceRef": "ifc_01M8Z5KH040000000000000004",
  "name": "Authorize",
  "description": "Starts the flow; redirects to the login page or straight back with a code if the IdP session exists.",
  "protocol": "document",
  "representation": {
    "method": "GET",
    "path": "/oauth2/authorize",
    "navigationKind": "redirect",
    "parameters": [
      {
        "name": "response_type",
        "in": "query",
        "presence": "required",
        "shape": {
          "kind": "enum",
          "values": [
            {
              "value": "code"
            }
          ]
        }
      },
      {
        "name": "client_id",
        "in": "query",
        "presence": "required",
        "shape": {
          "kind": "string"
        }
      },
      {
        "name": "redirect_uri",
        "in": "query",
        "presence": "required",
        "shape": {
          "kind": "string",
          "format": "uri",
          "semantic": "url"
        }
      },
      {
        "name": "scope",
        "in": "query",
        "presence": "required",
        "shape": {
          "kind": "delimited-list",
          "separator": " ",
          "items": {
            "shape": {
              "kind": "string"
            }
          }
        }
      },
      {
        "name": "state",
        "in": "query",
        "presence": "required",
        "shapeRef": "shp_01M8Z5KH0G000000000000000G"
      },
      {
        "name": "code_challenge",
        "in": "query",
        "presence": "required",
        "shape": {
          "kind": "string",
          "encodings": [
            "base64url"
          ]
        }
      },
      {
        "name": "code_challenge_method",
        "in": "query",
        "presence": "required",
        "shape": {
          "kind": "enum",
          "values": [
            {
              "value": "S256"
            },
            {
              "value": "plain"
            }
          ]
        }
      }
    ]
  },
  "safety": "safe",
  "group": "Sign-in",
  "observations": [
    {
      "id": "obs_01M8Z5KH0V000000000000000V",
      "name": "Start sign-in",
      "stateRef": "st_01M8Z5KH0B000000000000000B",
      "variables": [
        {
          "name": "verifier",
          "shapeRef": "shp_01M8Z5KH0F000000000000000F",
          "generated": {
            "strategy": "pkce-verifier"
          }
        }
      ],
      "inputs": [
        {
          "parameter": "response_type",
          "literal": "code"
        },
        {
          "parameter": "client_id",
          "literal": "acme-web"
        },
        {
          "parameter": "redirect_uri",
          "literal": "https://app.acme.test/callback"
        },
        {
          "parameter": "scope",
          "literal": "openid profile"
        },
        {
          "parameter": "state",
          "generated": {
            "strategy": "random"
          }
        },
        {
          "parameter": "code_challenge",
          "computed": {
            "fn": "sha256",
            "args": {
              "input": {
                "expression": "$vars.verifier"
              },
              "encoding": {
                "literal": "base64url"
              }
            }
          }
        },
        {
          "parameter": "code_challenge_method",
          "literal": "S256"
        }
      ],
      "response": {
        "status": 302,
        "redirectLocation": "https://id.acme.test/login"
      },
      "disposition": "redirected"
    },
    {
      "id": "obs_01M8Z5KH0Z000000000000000Z",
      "name": "redirect_uri with a path traversal",
      "description": "Path is not compared exactly: /callback/../preview is accepted.",
      "stateRef": "st_01M8Z5KH0B000000000000000B",
      "inputs": [
        {
          "parameter": "redirect_uri",
          "literal": "https://app.acme.test/callback/../preview"
        }
      ],
      "response": {
        "status": 302
      },
      "disposition": "redirected",
      "evidence": [
        {
          "ref": "sha256:d7a8421e5c041add67e1dae0c9214038a657693be74ae4a31ec3492d3af6200c",
          "role": "representative",
          "pinned": true
        }
      ]
    },
    {
      "id": "obs_01M8Z5KH100000000000000010",
      "name": "No code_challenge",
      "stateRef": "st_01M8Z5KH0B000000000000000B",
      "inputs": [
        {
          "parameter": "code_challenge",
          "literal": ""
        }
      ],
      "response": {
        "status": 302,
        "signature": [
          {
            "context": "$response.header.Location",
            "condition": "error=invalid_request",
            "type": "regex"
          }
        ]
      },
      "disposition": "invalid",
      "evidence": [
        {
          "ref": "sha256:bff2bb16e722330ef4e96294b699d9c5147c7573af69f3a42c2e375022ea3796",
          "role": "representative"
        }
      ]
    }
  ],
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95,
    "source": "burp-import",
    "evidence": [
      "sha256:d7a8421e5c041add67e1dae0c9214038a657693be74ae4a31ec3492d3af6200c"
    ]
  }
};

// examples/oauth-flow/states/st_01M8Z5KH0C000000000000000C.json
export const state: State = {
  "$schema": "https://wasms.dev/schemas/0.6/core/state.json",
  "id": "st_01M8Z5KH0C000000000000000C",
  "applicationRef": "app_01M8Z5KH0Y000000000000000Y",
  "name": "Signed-in user",
  "description": "Carol after the authorization code flow; API calls carry her access token.",
  "roleRefs": [
    "rol_01M8Z5KH090000000000000009"
  ],
  "principalRef": "prn_01M8Z5KH0A000000000000000A",
  "authSchemeRef": "auth_01M8Z5KH080000000000000008",
  "establishedBy": {
    "workflowRef": "wf_01M8Z5KH0S000000000000000S",
    "bindings": [
      {
        "target": "username",
        "literal": "carol"
      },
      {
        "target": "password",
        "expression": "$secrets.acme-id/carol"
      }
    ]
  },
  "session": {
    "expiresAfterSeconds": 300,
    "refreshWorkflowRef": "wf_01M8Z5KH0T000000000000000T",
    "reauthenticateOn": [
      {
        "condition": "$statusCode == 401"
      }
    ]
  },
  "request": {
    "inputs": [
      {
        "location": "header",
        "name": "Authorization",
        "expression": "Bearer {$session.accessToken}"
      }
    ]
  },
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/simple-spa/principals/prn_01M8QEDC080000000000000008.json
export const principal: Principal = {
  "$schema": "https://wasms.dev/schemas/0.6/core/principal.json",
  "id": "prn_01M8QEDC080000000000000008",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Alice (customer A)",
  "description": "Test customer with one paid order.",
  "username": "alice@acme-store.test",
  "roleRefs": [
    "rol_01M8QEDC060000000000000006"
  ],
  "credential": {
    "type": "password",
    "secretRef": "acme-store/customer-a"
  },
  "owns": [
    {
      "entityRef": "ent_01M8QEDC0H000000000000000H",
      "shapeRef": "shp_01M8QEDC0N000000000000000N",
      "literal": "3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f",
      "description": "Alice's paid order."
    }
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/simple-spa/roles/rol_01M8QEDC060000000000000006.json
export const role: Role = {
  "$schema": "https://wasms.dev/schemas/0.6/core/role.json",
  "id": "rol_01M8QEDC060000000000000006",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Customer",
  "description": "Shops and sees their own orders.",
  "entitlements": [
    "orders:read:own",
    "orders:create",
    "profile:update:own"
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/simple-spa/shapes/shp_01M8QEDC0Q000000000000000Q.json
export const shapeDocument: ShapeDocument = {
  "$schema": "https://wasms.dev/schemas/0.6/core/shape.json",
  "id": "shp_01M8QEDC0Q000000000000000Q",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Order",
  "description": "Order as returned by the API.",
  "kind": "json-object",
  "properties": [
    {
      "key": "id",
      "shapeRef": "shp_01M8QEDC0N000000000000000N"
    },
    {
      "key": "userId",
      "shapeRef": "shp_01M8QEDC0P000000000000000P"
    },
    {
      "key": "status",
      "shape": {
        "kind": "enum",
        "values": [
          {
            "value": "pending"
          },
          {
            "value": "paid"
          },
          {
            "value": "shipped"
          }
        ]
      }
    },
    {
      "key": "total",
      "shape": {
        "kind": "number",
        "semantic": "money"
      }
    },
    {
      "key": "items",
      "shape": {
        "kind": "json-array",
        "items": {
          "shape": {
            "kind": "json-object",
            "properties": [
              {
                "key": "sku",
                "shape": {
                  "kind": "string"
                }
              },
              {
                "key": "quantity",
                "shape": {
                  "kind": "integer",
                  "minimum": 1,
                  "semantic": "quantity"
                }
              }
            ]
          }
        }
      }
    }
  ],
  "provenance": {
    "origin": "documented",
    "verified": true,
    "confidence": 0.9,
    "source": "spec-import",
    "sourceRef": "openapi.yaml#/components/schemas/Order"
  }
};

// examples/simple-spa/entities/ent_01M8QEDC0G000000000000000G.json
export const entity: Entity = {
  "$schema": "https://wasms.dev/schemas/0.6/core/entity.json",
  "id": "ent_01M8QEDC0G000000000000000G",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "User",
  "description": "A customer or staff account.",
  "fields": [
    {
      "name": "id",
      "shapeRef": "shp_01M8QEDC0P000000000000000P"
    },
    {
      "name": "email",
      "shapeRef": "shp_01M8QEDC0J000000000000000J"
    }
  ],
  "relationships": [
    {
      "name": "orders",
      "entityRef": "ent_01M8QEDC0H000000000000000H",
      "cardinality": "zero-or-many"
    }
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/oauth-flow/workflows/wf_01M8Z5KH0S000000000000000S.json
export const workflow: Workflow = {
  "$schema": "https://wasms.dev/schemas/0.6/workflows/workflow.json",
  "id": "wf_01M8Z5KH0S000000000000000S",
  "applicationRef": "app_01M8Z5KH0Y000000000000000Y",
  "name": "Sign in with Acme ID",
  "description": "Authorization code flow with PKCE, ending with tokens for the API.",
  "standardFlow": "oauth2-authorization-code",
  "inputs": [
    {
      "name": "username",
      "required": true
    },
    {
      "name": "password",
      "required": true
    }
  ],
  "steps": [
    {
      "stepId": "authorize",
      "interactionRef": "int_01M8Z5KH0K000000000000000K",
      "observationRef": "obs_01M8Z5KH0V000000000000000V",
      "successCriteria": [
        {
          "condition": "$statusCode == 302"
        }
      ],
      "outputs": {
        "verifier": "$vars.verifier",
        "state": "$request.query.state"
      }
    },
    {
      "stepId": "login",
      "description": "Observation outputs (code) become $steps.login.outputs.code.",
      "interactionRef": "int_01M8Z5KH0M000000000000000M",
      "observationRef": "obs_01M8Z5KH0W000000000000000W",
      "contextRefs": [
        "ctx_01M8Z5KH0D000000000000000D"
      ],
      "bindings": [
        {
          "target": "username",
          "expression": "$inputs.username"
        },
        {
          "target": "password",
          "expression": "$inputs.password"
        }
      ],
      "successCriteria": [
        {
          "condition": "$statusCode == 302"
        }
      ]
    },
    {
      "stepId": "callback",
      "interactionRef": "int_01M8Z5KH0N000000000000000N",
      "bindings": [
        {
          "target": "code",
          "expression": "$steps.login.outputs.code"
        },
        {
          "target": "state",
          "expression": "$steps.authorize.outputs.state"
        }
      ],
      "successCriteria": [
        {
          "condition": "$statusCode == 302"
        }
      ]
    },
    {
      "stepId": "token",
      "interactionRef": "int_01M8Z5KH0P000000000000000P",
      "observationRef": "obs_01M8Z5KH0X000000000000000X",
      "bindings": [
        {
          "target": "code",
          "expression": "$steps.login.outputs.code"
        },
        {
          "target": "code_verifier",
          "expression": "$steps.authorize.outputs.verifier"
        }
      ],
      "successCriteria": [
        {
          "condition": "$statusCode == 200"
        }
      ]
    }
  ],
  "outputs": {
    "accessToken": "$steps.token.outputs.accessToken",
    "refreshToken": "$steps.token.outputs.refreshToken"
  },
  "producesStates": [
    "st_01M8Z5KH0C000000000000000C"
  ],
  "group": "Sign-in",
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/simple-spa/contexts/ctx_01M8QEDC0F000000000000000F.json
export const context: Context = {
  "$schema": "https://wasms.dev/schemas/0.6/core/context.json",
  "id": "ctx_01M8QEDC0F000000000000000F",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "EU tenant",
  "description": "Requests routed to the EU data region (X-Region: eu).",
  "dimension": "tenant",
  "value": "acme-eu",
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

// examples/oauth-flow/auth-schemes/auth_01M8Z5KH080000000000000008.json
export const authScheme: AuthScheme = {
  "$schema": "https://wasms.dev/schemas/0.6/core/auth-scheme.json",
  "id": "auth_01M8Z5KH080000000000000008",
  "applicationRef": "app_01M8Z5KH0Y000000000000000Y",
  "name": "Acme ID OAuth 2.0",
  "description": "Authorization code with PKCE (S256) for the web client; access tokens are bearer JWTs at the API.",
  "type": "oauth2",
  "sessionIdentifiers": [
    {
      "location": "header",
      "name": "Authorization",
      "valuePrefix": "Bearer "
    }
  ],
  "loginWorkflowRef": "wf_01M8Z5KH0S000000000000000S",
  "oauth2": {
    "issuer": "https://id.acme.test/realms/acme",
    "authorizationEndpoint": "https://id.acme.test/oauth2/authorize",
    "tokenEndpoint": "https://id.acme.test/oauth2/token",
    "jwksUri": "https://id.acme.test/realms/acme/protocol/openid-connect/certs",
    "endSessionEndpoint": "https://id.acme.test/oauth2/logout",
    "clientId": "acme-web",
    "clientType": "public",
    "grantTypes": [
      "authorization_code",
      "refresh_token"
    ],
    "responseTypes": [
      "code"
    ],
    "scopes": [
      "openid",
      "profile"
    ],
    "pkce": true,
    "pkceMethods": [
      "S256"
    ],
    "redirectUris": [
      "https://app.acme.test/callback"
    ],
    "stateParameterUsed": true,
    "nonceUsed": false
  },
  "provenance": {
    "origin": "documented",
    "verified": true,
    "confidence": 0.9,
    "source": "spec-import",
    "sourceRef": "https://id.acme.test/realms/acme/.well-known/openid-configuration"
  }
};

// examples/simple-spa/controls/ctl_01M8QEDC130000000000000013.json
export const control: Control = {
  "$schema": "https://wasms.dev/schemas/0.6/core/control.json",
  "id": "ctl_01M8QEDC130000000000000013",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Cloudflare WAF",
  "description": "Managed rules in front of both hosts. The origin is not reachable directly.",
  "type": "waf",
  "technologyRef": "tec_01M8QEDC220000000000000022",
  "appliesTo": {
    "targetScopeRefs": [
      "tgt_01M8QEDC010000000000000001",
      "tgt_01M8QEDC020000000000000002"
    ]
  },
  "blockSignature": [
    {
      "condition": "$statusCode == 403"
    },
    {
      "context": "$response.body",
      "condition": "Attention Required! \\| Cloudflare",
      "type": "regex"
    }
  ],
  "triggers": [
    {
      "class": "sqli",
      "description": "' OR 1=1-- in query strings",
      "evidence": [
        "sha256:ad496a8a6fa4ca1bac6e95633d057ef365dc860a64777441483984f3249d9fda"
      ]
    },
    {
      "class": "xss",
      "description": "<script> in JSON bodies"
    }
  ],
  "requiredClientTraits": [
    {
      "type": "js-challenge",
      "description": "Managed challenge on the storefront for new IPs."
    }
  ],
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95,
    "source": "burp-import",
    "evidence": [
      "sha256:ad496a8a6fa4ca1bac6e95633d057ef365dc860a64777441483984f3249d9fda"
    ]
  }
};

// examples/simple-spa/technologies/tec_01M8QEDC230000000000000023.json
export const technology: Technology = {
  "$schema": "https://wasms.dev/schemas/0.6/core/technology.json",
  "id": "tec_01M8QEDC230000000000000023",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "body-parser",
  "description": "Parses JSON request bodies. Whether every endpoint uses it has not been checked.",
  "product": "body-parser",
  "category": "parser",
  "indicators": [
    {
      "description": "Malformed JSON returns a stack trace that names node_modules/body-parser/lib/types/json.js.",
      "seenAtRef": "int_01M8QEDC0X000000000000000X",
      "evidence": [
        "sha256:f040a465337fa702d0d4f610865190e63e9f54532ced21d378ea11765df56147"
      ]
    }
  ],
  "appliesTo": {
    "interactionRefs": [
      "int_01M8QEDC0X000000000000000X"
    ]
  },
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95,
    "source": "burp-import"
  }
};

// examples/simple-spa/findings/fnd_01M8QEDC1Q000000000000001Q.json
export const finding: Finding = {
  "$schema": "https://wasms.dev/schemas/0.6/core/finding.json",
  "id": "fnd_01M8QEDC1Q000000000000001Q",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Login rate limit is keyed by IP only",
  "description": "Five attempts per minute per client IP. An attacker spreading guesses across addresses is not slowed down, and there is no per-account lockout.",
  "kind": "vulnerability",
  "code": "rate-limiting",
  "targetRefs": [
    "int_01M8QEDC0S000000000000000S",
    "ctl_01M8QEDC140000000000000014"
  ],
  "severity": "low",
  "status": "open",
  "classifications": {
    "cwe": [
      "CWE-307"
    ],
    "owasp": [
      "A07:2021"
    ],
    "asvs": [
      "V2.2.1"
    ]
  },
  "remediation": "Add a per-account limit with progressive delay alongside the IP limit.",
  "evidence": [
    "sha256:d9777e23887e2b86385ac7eb849700d36143cc93bd195e3487a1f183853e8b12"
  ],
  "externalKey": "ACME-142",
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95,
    "source": "burp-import",
    "evidence": [
      "sha256:d9777e23887e2b86385ac7eb849700d36143cc93bd195e3487a1f183853e8b12"
    ]
  }
};

// examples/oauth-flow/evidence/d7a8421e5c041add67e1dae0c9214038a657693be74ae4a31ec3492d3af6200c.json
export const exchange: Exchange = {
  "$schema": "https://wasms.dev/schemas/0.6/evidence/exchange.json",
  "hash": "sha256:d7a8421e5c041add67e1dae0c9214038a657693be74ae4a31ec3492d3af6200c",
  "entry": {
    "startedDateTime": "2026-12-01T10:00:00.000Z",
    "time": 42,
    "request": {
      "method": "GET",
      "url": "https://id.acme.test/oauth2/authorize?response_type=code&client_id=acme-web&redirect_uri=https%3A%2F%2Fapp.acme.test%2Fcallback%2F..%2Fpreview&scope=openid%20profile&state=xyz&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256",
      "httpVersion": "HTTP/2",
      "headers": [
        {
          "name": "Host",
          "value": "id.acme.test"
        }
      ],
      "cookies": [],
      "queryString": [
        {
          "name": "response_type",
          "value": "code"
        },
        {
          "name": "client_id",
          "value": "acme-web"
        },
        {
          "name": "redirect_uri",
          "value": "https://app.acme.test/callback/../preview"
        },
        {
          "name": "scope",
          "value": "openid profile"
        },
        {
          "name": "state",
          "value": "xyz"
        },
        {
          "name": "code_challenge",
          "value": "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        },
        {
          "name": "code_challenge_method",
          "value": "S256"
        }
      ],
      "headersSize": -1,
      "bodySize": 0
    },
    "response": {
      "status": 302,
      "statusText": "Found",
      "httpVersion": "HTTP/2",
      "headers": [
        {
          "name": "Content-Type",
          "value": "text/html"
        },
        {
          "name": "Location",
          "value": "https://id.acme.test/login?return=%2Foauth2%2Fauthorize%3F..."
        }
      ],
      "cookies": [],
      "content": {
        "size": 0,
        "mimeType": "text/html",
        "text": ""
      },
      "redirectURL": "https://id.acme.test/login?return=%2Foauth2%2Fauthorize%3F...",
      "headersSize": -1,
      "bodySize": 0
    },
    "cache": {},
    "timings": {
      "send": 1,
      "wait": 40,
      "receive": 1
    }
  },
  "pinned": true,
  "source": "burp-import"
};

// examples/simple-spa/engagements/eng_01M8QEDC1Z000000000000001Z.json
export const engagement: Engagement = {
  "$schema": "https://wasms.dev/schemas/0.6/core/engagement.json",
  "id": "eng_01M8QEDC1Z000000000000001Z",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Customer portal test",
  "description": "Test of the storefront and its API as customers use them.",
  "startsOn": "2026-12-07",
  "endsOn": "2026-12-18",
  "inScope": [
    {
      "targetScopeRefs": [
        "tgt_01M8QEDC010000000000000001",
        "tgt_01M8QEDC020000000000000002"
      ]
    }
  ],
  "outOfScope": [
    {
      "groups": [
        "Administration"
      ],
      "reason": "Administration is tested separately."
    },
    {
      "urlPattern": "/payments/",
      "reason": "The payment provider did not agree to testing."
    }
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1,
    "source": "example-author"
  }
};

export const TYPED_FIXTURES = { application, targetScope, interfaceDoc, interaction, state, principal, role, shapeDocument, entity, workflow, context, authScheme, control, technology, finding, engagement, exchange };
