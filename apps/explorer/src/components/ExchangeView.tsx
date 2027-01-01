import type { Exchange } from "@wasms/core";
import { useEffect, useState } from "react";
import type { LoadedApp } from "../store/explorer";
import { Method } from "./badges";

/** One recorded request and its response. It is read from the backend when shown; nothing is cached in the store. */
export function ExchangeView({ app, hash }: { app: LoadedApp; hash: string }) {
  const { backend, summary } = app;
  const [exchange, setExchange] = useState<Exchange | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setExchange(undefined);
    backend.getExchange(summary.slug, hash).then(
      (e) => live && setExchange(e ?? null),
      () => live && setExchange(null),
    );
    return () => {
      live = false;
    };
  }, [backend, summary.slug, hash]);
  if (exchange === undefined) return <p className="muted">Loading exchange…</p>;
  if (exchange === null) return <p className="v-error">This exchange is not stored with the application.</p>;
  const { request, response } = exchange.entry;
  const facts: Array<[string, string | undefined, boolean]> = [
    ["Status", response ? String(response.status) : undefined, true],
    ["Started", exchange.entry.startedDateTime, false],
    ["Wire record", exchange.wireRef ? `${exchange.wireRef.slice(0, 19)}…` : undefined, true],
    ["Batch", exchange.batch ? `${exchange.batch.strategy} · ${exchange.batch.position ?? "?"}/${exchange.batch.size ?? "?"}` : undefined, false],
  ];
  return (
    <div className="exchange">
      <p className="mono">
        <Method verb={request.method} /> {request.url}
      </p>
      <dl className="fields">
        {facts.map(
          ([label, value, mono]) =>
            value && (
              <div key={label} className="exchange-fact">
                <dt>{label}</dt>
                <dd className={mono ? "mono" : undefined}>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <div className="exchange-parts">
        <section>
          <h4>Request headers</h4>
          <pre className="http">{request.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}</pre>
          {request.postData?.text && (
            <>
              <h4>Request body</h4>
              <pre className="http">{request.postData.text}</pre>
            </>
          )}
        </section>
        {response && (
          <section>
            <h4>Response headers</h4>
            <pre className="http">{response.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}</pre>
            {response.content?.text && (
              <>
                <h4>Response body</h4>
                <pre className="http">{response.content.text}</pre>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

/** Several exchanges of one fact: the first, and the others on request. */
export function Exchanges({ app, hashes }: { app: LoadedApp; hashes: string[] }) {
  const [at, setAt] = useState(0);
  return (
    <div className="review-exchange">
      {hashes.length > 1 && (
        <div className="segmented" role="group" aria-label="Exchange">
          {hashes.map((h, n) => (
            <button key={h} className={n === at ? "on" : ""} aria-pressed={n === at} title={h} onClick={() => setAt(n)}>
              {n + 1}
            </button>
          ))}
        </div>
      )}
      <ExchangeView app={app} hash={hashes[at] ?? hashes[0]!} />
    </div>
  );
}
