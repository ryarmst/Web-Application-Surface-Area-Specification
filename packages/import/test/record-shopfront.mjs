#!/usr/bin/env node
// Records the shopfront fixtures in test/fixtures from a running shopfront
// (~/projects/wasms-targets: `docker compose up -d --build shopfront`, then
// `docker compose restart shopfront` for clean state).
//
//   node test/record-shopfront.mjs [base-url]
//
// It drives the application the way its own client (public/app.js) and a
// tester would: an anonymous visitor, then Alice and Bob signed in, with the
// requests interleaved. Every request and response is written as a HAR 1.2
// entry with the exact headers sent and received. Pages load app.css and
// app.js the first time, so the importer's static-asset filter has something
// to skip. WebSocket traffic is not recorded (HAR 1.2 has no place for it).
//
// Writes:
//   fixtures/shopfront-session.har   the main capture
//   fixtures/shopfront-revisit.har   a later, overlapping capture (re-import tests)
//   fixtures/shopfront-burp.xml      a few of Bob's requests as a Burp Suite XML export
import http from "node:http";
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] ?? "http://127.0.0.1:8081";
const base = new URL(BASE);
const OUT = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const UA = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const agent = new http.Agent({ keepAlive: true });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

let entries = [];
const burpItems = [];

function send(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const started = new Date();
    const t0 = performance.now();
    const req = http.request({ host: base.hostname, port: base.port, method, path, headers: Object.fromEntries(headers.map((h) => [h.name, h.value])), agent, setHost: false }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ started, ms: Math.round(performance.now() - t0), res, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const textual = (mime) => /^text\/|json|xml|javascript|x-www-form-urlencoded/i.test(mime);

function parseSetCookie(value) {
  const [pair, ...attrs] = value.split(";").map((s) => s.trim());
  const eq = pair.indexOf("=");
  const cookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1) };
  for (const a of attrs) {
    const [k, v] = a.split("=");
    const key = k.toLowerCase();
    if (key === "path") cookie.path = v;
    else if (key === "domain") cookie.domain = v;
    else if (key === "expires") cookie.expires = new Date(v).toISOString();
    else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "secure") cookie.secure = true;
    else if (key === "samesite") cookie.sameSite = v;
  }
  return cookie;
}

class Browser {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
    this.loadedAssets = false;
  }

  async request(method, path, { headers = [], body, contentType, burp = false } = {}) {
    const all = [{ name: "Host", value: base.host }, { name: "User-Agent", value: UA }, ...headers];
    if (this.cookies.size) all.push({ name: "Cookie", value: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") });
    const data = body === undefined ? undefined : Buffer.from(body);
    if (data) {
      if (contentType && !all.some((h) => h.name.toLowerCase() === "content-type")) all.push({ name: "Content-Type", value: contentType });
      all.push({ name: "Content-Length", value: String(data.length) });
    }
    all.push({ name: "Connection", value: "keep-alive" });
    const { started, ms, res, body: resBody } = await send(method, path, all, data);
    const resHeaders = [];
    for (let i = 0; i < res.rawHeaders.length; i += 2) resHeaders.push({ name: res.rawHeaders[i], value: res.rawHeaders[i + 1] });
    const setCookies = resHeaders.filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => parseSetCookie(h.value));
    for (const c of setCookies) {
      if (!c.value || (c.expires && new Date(c.expires) < new Date())) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    const mime = res.headers["content-type"] ?? "";
    const url = new URL(path, BASE);
    const reqCookie = all.find((h) => h.name === "Cookie")?.value;
    const entry = {
      startedDateTime: started.toISOString(),
      time: ms,
      request: {
        method,
        url: url.toString(),
        httpVersion: "HTTP/1.1",
        cookies: reqCookie ? reqCookie.split("; ").map((p) => ({ name: p.slice(0, p.indexOf("=")), value: p.slice(p.indexOf("=") + 1) })) : [],
        headers: all,
        queryString: [...url.searchParams].map(([name, value]) => ({ name, value })),
        ...(data ? { postData: { mimeType: all.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "", text: data.toString("utf8") } } : {}),
        headersSize: -1,
        bodySize: data ? data.length : 0,
      },
      response: {
        status: res.statusCode,
        statusText: res.statusMessage ?? "",
        httpVersion: `HTTP/${res.httpVersion}`,
        cookies: setCookies,
        headers: resHeaders,
        content: {
          size: resBody.length,
          mimeType: mime,
          ...(resBody.length ? (textual(mime) ? { text: resBody.toString("utf8") } : { text: resBody.toString("base64"), encoding: "base64" }) : {}),
        },
        redirectURL: res.headers.location ?? "",
        headersSize: -1,
        bodySize: resBody.length,
      },
      cache: {},
      timings: { send: 0, wait: ms, receive: 0 },
    };
    entries.push(entry);
    if (burp) burpItems.push({ entry, method, path, all, data, res, resHeaders, resBody, started });
    return { status: res.statusCode, headers: res.headers, body: resBody, json: () => JSON.parse(resBody.toString("utf8")) };
  }

  /** A top-level navigation, as a browser sends it, plus the page's stylesheet and script the first time. */
  async page(path, referer) {
    const r = await this.request("GET", path, {
      headers: [
        { name: "Accept", value: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
        { name: "Accept-Language", value: "en-CA,en;q=0.7" },
        ...(referer ? [{ name: "Referer", value: new URL(referer, BASE).toString() }] : []),
        { name: "Upgrade-Insecure-Requests", value: "1" },
        { name: "Sec-Fetch-Dest", value: "document" },
        { name: "Sec-Fetch-Mode", value: "navigate" },
      ],
    });
    if (r.status === 200 && !this.loadedAssets) {
      this.loadedAssets = true;
      await this.request("GET", "/static/app.css", { headers: [{ name: "Accept", value: "text/css,*/*;q=0.1" }, { name: "Referer", value: new URL(path, BASE).toString() }, { name: "Sec-Fetch-Dest", value: "style" }] });
      await this.request("GET", "/static/app.js", { headers: [{ name: "Accept", value: "*/*" }, { name: "Referer", value: new URL(path, BASE).toString() }, { name: "Sec-Fetch-Dest", value: "script" }] });
    }
    return r;
  }

  /** What public/app.js's api() sends: JSON content type and the XSRF cookie echoed, on every call. */
  async api(method, path, body, { page = "/", xsrf = true, burp = false } = {}) {
    return this.request(method, path, {
      headers: [
        { name: "Accept", value: "*/*" },
        { name: "Accept-Language", value: "en-CA,en;q=0.7" },
        { name: "Referer", value: new URL(page, BASE).toString() },
        { name: "Content-Type", value: "application/json" },
        ...(xsrf ? [{ name: "X-XSRF-TOKEN", value: this.cookies.get("XSRF-TOKEN") ?? "" }] : []),
        { name: "Sec-Fetch-Dest", value: "empty" },
        { name: "Sec-Fetch-Mode", value: "cors" },
      ],
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      burp,
    });
  }

  async login(email, password) {
    await this.page("/login");
    return this.api("POST", "/api/session", { email, password }, { page: "/login" });
  }
}

function writeHar(file, list) {
  const har = { log: { version: "1.2", creator: { name: "wasms record-shopfront", version: "1" }, pages: [], entries: list } };
  writeFileSync(join(OUT, file), JSON.stringify(har, null, 2) + "\n");
  console.log(`${file}: ${list.length} entries`);
}

const burpTime = (d) => d.toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 UTC $4");

function writeBurp(file, items) {
  const raw = (start, headers, body) => Buffer.concat([Buffer.from(`${start}\r\n${headers.map((h) => `${h.name}: ${h.value}`).join("\r\n")}\r\n\r\n`, "latin1"), body ?? Buffer.alloc(0)]);
  const xml = [
    '<?xml version="1.1"?>',
    "<!DOCTYPE items [",
    "<!ELEMENT items (item*)>",
    '<!ATTLIST items burpVersion CDATA "">',
    '<!ATTLIST items exportTime CDATA "">',
    "<!ELEMENT item (time, url, host, port, protocol, method, path, extension, request, status, responselength, mimetype, response, comment)>",
    "]>",
    `<items burpVersion="2025.12" exportTime="${burpTime(items[0].started)}">`,
  ];
  for (const it of items) {
    const req = raw(`${it.method} ${it.path} HTTP/1.1`, it.all, it.data);
    const res = raw(`HTTP/${it.res.httpVersion} ${it.res.statusCode} ${it.res.statusMessage}`, it.resHeaders, it.resBody);
    const mime = /json/.test(it.res.headers["content-type"] ?? "") ? "JSON" : /html/.test(it.res.headers["content-type"] ?? "") ? "HTML" : "text";
    const ext = it.path.split("?")[0].match(/\.([a-z0-9]+)$/i)?.[1] ?? "null";
    xml.push(
      "  <item>",
      `    <time>${burpTime(it.started)}</time>`,
      `    <url><![CDATA[${new URL(it.path, BASE)}]]></url>`,
      `    <host ip="${base.hostname}">${base.hostname}</host>`,
      `    <port>${base.port}</port>`,
      "    <protocol>http</protocol>",
      `    <method><![CDATA[${it.method}]]></method>`,
      `    <path><![CDATA[${it.path}]]></path>`,
      `    <extension>${ext}</extension>`,
      `    <request base64="true"><![CDATA[${req.toString("base64")}]]></request>`,
      `    <status>${it.res.statusCode}</status>`,
      `    <responselength>${res.length}</responselength>`,
      `    <mimetype>${mime}</mimetype>`,
      `    <response base64="true"><![CDATA[${res.toString("base64")}]]></response>`,
      "    <comment></comment>",
      "  </item>",
    );
  }
  xml.push("</items>", "");
  writeFileSync(join(OUT, file), xml.join("\n"));
  console.log(`${file}: ${items.length} items`);
}

// ---------- capture 1: anonymous, Alice and Bob ----------
const anon = new Browser("anonymous");
await anon.page("/");
let r = await anon.api("GET", `/api/products?${new URLSearchParams({ filter: b64({}), limit: "4" })}`);
await anon.api("GET", `/api/products?${new URLSearchParams({ filter: b64({}), limit: "4", cursor: r.json().nextCursor })}`);
await anon.page("/product/SKU-1001", "/");
await anon.api("GET", "/api/products/SKU-1001/reviews", undefined, { page: "/product/SKU-1001" });
await anon.page("/cart", "/product/SKU-1001");
await anon.page("/login?next=%2Fcart", "/product/SKU-1001");
await anon.api("GET", "/api/me");
await anon.api("GET", "/api/csrf");
await anon.request("GET", "/robots.txt", { headers: [{ name: "Accept", value: "*/*" }] });
await anon.api("GET", "/api/health");

const alice = new Browser("alice");
await alice.login("alice@shop.test", "alice-pass");
await alice.page("/", "/login");
await alice.api("GET", `/api/products?${new URLSearchParams({ filter: b64({ category: "kitchen" }), limit: "4" })}`);

const bob = new Browser("bob");
await bob.page("/login");
await bob.api("POST", "/api/session", { email: "bob@shop.test", password: "bob-pas" }, { page: "/login" });
await bob.api("POST", "/api/session", { email: "bob@shop.test", password: "bob-pass" }, { page: "/login" });

await alice.page("/product/SKU-1002", "/");
await alice.api("POST", "/api/cart/items", { sku: "SKU-1002", qty: 1 }, { page: "/product/SKU-1002" });
await alice.api("GET", "/api/products/SKU-1002/reviews", undefined, { page: "/product/SKU-1002" });
await alice.api("POST", "/api/products/SKU-1002/reviews", { rating: 5, body: "Does what it says." }, { page: "/product/SKU-1002" });

await bob.page("/orders", "/login");
await bob.api("GET", "/api/orders", undefined, { page: "/orders", burp: true });
await bob.page("/orders/ord_9b22e0f3", "/orders");
await bob.api("GET", "/api/orders/ord_9b22e0f3", undefined, { page: "/orders/ord_9b22e0f3", burp: true });
await bob.api("POST", "/api/ws-ticket", undefined, { page: "/orders/ord_9b22e0f3" });

await alice.page("/cart", "/product/SKU-1002");
await alice.api("GET", "/api/cart", undefined, { page: "/cart" });
await alice.api("POST", "/api/cart/coupon", { code: "WELCOME10" }, { page: "/cart" });
await alice.api("GET", "/api/cart", undefined, { page: "/cart" });
r = await alice.api("POST", "/api/orders", undefined, { page: "/cart" });
const newOrder = r.json().id;
await alice.page(`/orders/${newOrder}`, "/cart");
await alice.api("GET", `/api/orders/${newOrder}`, undefined, { page: `/orders/${newOrder}` });
await alice.api("POST", "/api/ws-ticket", undefined, { page: `/orders/${newOrder}` });

// Bob, as a tester in Repeater: another customer's order, its invoice, a staff coupon, an unknown product.
await bob.api("GET", "/api/orders/ord_7c1f00a1", undefined, { page: "/orders", burp: true });
await bob.api("GET", "/api/orders/ord_7c1f00a1/invoice", undefined, { page: "/orders", burp: true });
await bob.api("POST", "/api/cart/items", { sku: "SKU-1005", qty: 1 }, { page: "/product/SKU-1005" });
await bob.api("POST", "/api/cart/coupon", { code: "STAFF50" }, { page: "/cart", burp: true });
await bob.api("POST", "/api/cart/items", { sku: "SKU-1006", qty: 2 }, { page: "/product/SKU-1006", xsrf: false });
await bob.api("GET", "/api/products/SKU-9999", undefined, { page: "/" });
await bob.api("GET", "/api/admin/users", undefined, { page: "/", burp: true });

await alice.page("/orders", `/orders/${newOrder}`);
await alice.api("GET", "/api/orders", undefined, { page: "/orders" });
await alice.api("GET", "/api/orders/ord_7c1f00a1/invoice", undefined, { page: "/orders" });
await alice.api("GET", "/api/me", undefined, { page: "/" });
await alice.api("PATCH", "/api/me", { displayName: "Alice A." }, { page: "/" });
// Profile picture: a multipart upload, as a form would send it, then the uploaded file.
const boundary = "----shopfrontAvatar7MA4YWxkTrZu0gW";
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#c33"/></svg>';
const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="me.svg"\r\nContent-Type: image/svg+xml\r\n\r\n${svg}\r\n--${boundary}--\r\n`;
r = await alice.request("POST", "/api/me/avatar", {
  headers: [{ name: "Accept", value: "*/*" }, { name: "Referer", value: new URL("/", BASE).toString() }, { name: "X-XSRF-TOKEN", value: alice.cookies.get("XSRF-TOKEN") ?? "" }],
  contentType: `multipart/form-data; boundary=${boundary}`,
  body: multipart,
});
await alice.request("GET", r.json().avatarUrl, { headers: [{ name: "Accept", value: "image/avif,image/webp,*/*" }, { name: "Referer", value: new URL("/", BASE).toString() }] });
// Cancelling: a shipped order is refused, the new one is cancelled.
await alice.api("POST", "/api/orders/ord_7c1f00a1/cancel", undefined, { page: "/orders/ord_7c1f00a1" });
await alice.api("POST", `/api/orders/${newOrder}/cancel`, undefined, { page: `/orders/${newOrder}` });
await alice.page("/admin", "/");
await alice.api("GET", "/api/admin/users", undefined, { page: "/admin" });
await alice.api("DELETE", "/api/cart/items/SKU-1002", undefined, { page: "/cart" });

// The payment provider's webhook (no session), and a tester's look at the debug endpoint.
const payload = JSON.stringify({ event: "payment.succeeded", orderId: newOrder });
const ts = String(Math.floor(Date.now() / 1000));
const sig = createHmac("sha256", "whsec_test_123").update(`${ts}.${payload}`).digest("hex");
const hook = new Browser("payments");
await hook.request("POST", "/api/webhooks/payment", {
  headers: [{ name: "User-Agent", value: "PayCo-Webhooks/2.1" }, { name: "Content-Type", value: "application/json" }, { name: "X-Shop-Timestamp", value: ts }, { name: "X-Shop-Signature", value: sig }],
  body: payload,
});
await anon.api("GET", "/api/debug/config");
await anon.api("GET", `/api/products?${new URLSearchParams({ filter: "notbase64!" })}`);

await bob.api("DELETE", "/api/session", undefined, { page: "/" });
await alice.api("DELETE", "/api/session", undefined, { page: "/" });
await alice.api("GET", "/api/me", undefined, { page: "/" });

writeHar("shopfront-session.har", entries);
writeBurp("shopfront-burp.xml", burpItems);

// ---------- capture 2: later, overlapping traffic ----------
entries = [];
const alice2 = new Browser("alice");
await alice2.login("alice@shop.test", "alice-pass");
await alice2.page("/orders", "/login");
await alice2.api("GET", "/api/orders", undefined, { page: "/orders" });
await alice2.api("GET", "/api/orders/ord_7c1f00a2", undefined, { page: "/orders/ord_7c1f00a2" });
await alice2.api("GET", "/api/products/SKU-1003", undefined, { page: "/" });
await alice2.api("POST", "/api/cart/items", { sku: "SKU-1003", qty: 1 }, { page: "/product/SKU-1003" });
await alice2.api("DELETE", "/api/cart/items/SKU-1003", undefined, { page: "/cart" });
await alice2.api("GET", "/api/me", undefined, { page: "/" });
const anon2 = new Browser("anonymous");
await anon2.api("GET", "/api/health");
await anon2.api("GET", "/api/orders");
writeHar("shopfront-revisit.har", entries);
agent.destroy();
