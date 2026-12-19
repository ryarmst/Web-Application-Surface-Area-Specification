import { toExchange, type Disposition } from "@wasms/core";
import { useMemo, useState } from "react";
import { notify } from "../actions/notice";
import { Dialog, openDialog } from "../components/Dialog";
import { ObjectLink } from "../components/objects";
import { CheckField, SelectField } from "../editors/fields";
import { DISPOSITIONS } from "../model/vocab";
import { interactionSummary, nameOf } from "../model/describe";
import { Changeset, newDocument, urlRegexFor, type Doc } from "../model/edit";
import { navigate, parseHash, withSelection } from "../routing";
import { explorerStore, useExplorer } from "../store/explorer";
import { classify, matchCapture, observationFrom, scaffoldInteraction } from "./match";
import { parseRequest, parseResponse, toHarEntry, type ParsedRequest, type ParsedResponse } from "./parse";

const LAST_STATE = "wasms-explorer-capture-state";

export const openCapture = (): void => void openDialog((close) => <QuickCapture onClose={close} />);

/**
 * Quick capture (plan 6, item 1): paste a request (raw HTTP or cURL) and
 * optionally its response. A matching Interaction gets a new Observation;
 * otherwise a new Interaction is scaffolded with its parameters. The response
 * becomes stored evidence, fills the status and proposes a signature.
 */
export function QuickCapture({ onClose }: { onClose(): void }) {
  const app = useExplorer((s) => s.app)!;
  const graph = app.graph;
  const [requestText, setRequestText] = useState("");
  const [responseText, setResponseText] = useState("");
  const [interfaceId, setInterfaceId] = useState<string>();
  const [stateRef, setStateRef] = useState<string | undefined>(() => {
    const last = localStorage.getItem(LAST_STATE);
    return last && graph.has(last) ? last : graph.states[0]?.id;
  });
  const [disposition, setDisposition] = useState<Disposition>();
  const [record, setRecord] = useState(true);
  const [keepEvidence, setKeepEvidence] = useState(!!app.backend.saveExchange);
  const [createScope, setCreateScope] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  const parsed = useMemo(() => {
    let request: ParsedRequest | undefined;
    let response: ParsedResponse | undefined;
    let requestError: string | undefined;
    let responseError: string | undefined;
    if (requestText.trim()) {
      try {
        request = parseRequest(requestText);
      } catch (err) {
        requestError = (err as Error).message;
      }
    }
    if (responseText.trim()) {
      try {
        response = parseResponse(responseText);
      } catch (err) {
        responseError = (err as Error).message;
      }
    }
    return { request, response, requestError, responseError };
  }, [requestText, responseText]);

  const match = useMemo(() => (parsed.request ? matchCapture(graph, parsed.request) : undefined), [graph, parsed.request]);
  const targetInterface = match?.interaction?.interfaceRef ?? interfaceId ?? match?.interfaces[0]?.id;
  const classified = useMemo(
    () => (parsed.request && parsed.response ? classify(graph, targetInterface, toHarEntry(parsed.request, parsed.response)) : undefined),
    [graph, targetInterface, parsed.request, parsed.response],
  );
  const effectiveDisposition = disposition ?? classified?.disposition;
  const needsScope = !!parsed.request && !match?.targetScope;
  const origin = parsed.request ? new URL(parsed.request.url).origin : "";
  const scaffold = useMemo(
    () => (parsed.request && match && !match.interaction && targetInterface ? scaffoldInteraction(graph, targetInterface, parsed.request, match.path) : undefined),
    [graph, parsed.request, match, targetInterface],
  );

  const canSubmit = !!parsed.request && !busy && (!!match?.interaction || !!targetInterface || (needsScope && createScope)) && (!record || !!stateRef);

  const submit = async () => {
    const request = parsed.request!;
    setBusy(true);
    setFailure(undefined);
    try {
      let hash: string | undefined;
      if (keepEvidence) {
        const exchange = await toExchange(toHarEntry(request, parsed.response), { source: "wasms-explorer capture" });
        await explorerStore().getState().addEvidence([exchange]);
        hash = exchange.hash;
      }
      const state = explorerStore().getState();
      const g = state.app!.graph;
      const set = new Changeset(g);
      let ifaceId = targetInterface;
      let path = match!.path;
      if (needsScope) {
        const host = new URL(request.url).host;
        const scope = newDocument(g, "targetScope", { name: host, baseUrl: origin, urlRegex: urlRegexFor(origin), scheme: new URL(origin).protocol.replace(":", ""), tls: origin.startsWith("https:") });
        const iface = newDocument(g, "interface", { name: `${host} HTTP`, targetScopeRef: scope.id, protocol: "rest" });
        set.add(scope).add(iface);
        ifaceId = String(iface.id);
        path = new URL(request.url).pathname;
      }
      let interaction: Doc;
      if (match?.interaction) interaction = set.doc(match.interaction.id);
      else {
        // A new Interface is in the changeset, not yet in the graph; scaffold against a graph view that has it.
        interaction = needsScope ? scaffoldWith(set, ifaceId!, request, path, hash) : scaffoldInteraction(g, ifaceId!, request, path, hash);
        set.add(interaction);
      }
      let selected = String(interaction.id);
      if (record && stateRef) {
        const observation = observationFrom(g, interaction, request, path, { stateRef, disposition: effectiveDisposition, response: parsed.response, evidence: hash });
        interaction.observations = [...((interaction.observations as Doc[] | undefined) ?? []), observation];
        selected = String(observation.id);
        localStorage.setItem(LAST_STATE, stateRef);
      }
      const label = match?.interaction ? "Capture an Observation" : "Capture a new Interaction";
      if (!state.edit(label, set)) throw new Error("Nothing was changed.");
      const route = parseHash(window.location.hash);
      navigate(withSelection(route, selected), { replace: true });
      notify(record ? `Recorded an Observation on ${interaction.name}` : `Added ${interaction.name}`);
      onClose();
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Capture HTTP"
      onClose={onClose}
      wide
      footer={
        <>
          {failure && <span className="v-error" role="alert">{failure}</span>}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!canSubmit} onClick={() => void submit()}>
            {match?.interaction ? (record ? "Add Observation" : "Done") : record ? "Create Interaction and Observation" : "Create Interaction"}
          </button>
        </>
      }
    >
      <div className="capture">
        <label className="stack">
          <span>Request: raw HTTP or a cURL command</span>
          <textarea
            autoFocus
            className="mono"
            rows={9}
            aria-label="Request"
            placeholder={"GET /orders/42 HTTP/1.1\nHost: api.example.test\nAuthorization: Bearer …\n\nor: curl 'https://api.example.test/orders/42' -H 'Authorization: Bearer …'"}
            value={requestText}
            onChange={(e) => setRequestText(e.target.value)}
          />
          {parsed.requestError && <span className="field-error">{parsed.requestError}</span>}
        </label>
        <label className="stack">
          <span>Response (optional): raw HTTP</span>
          <textarea className="mono" rows={9} aria-label="Response" placeholder={"HTTP/1.1 200 OK\nContent-Type: application/json\n\n{…}"} value={responseText} onChange={(e) => setResponseText(e.target.value)} />
          {parsed.responseError && <span className="field-error">{parsed.responseError}</span>}
        </label>
      </div>
      {parsed.request && match && (
        <dl className="fields capture-result" aria-label="Capture result">
          <dt>Request</dt>
          <dd className="mono">
            {parsed.request.method} {parsed.request.url}
          </dd>
          <dt>Target Scope</dt>
          <dd>
            {match.targetScope ? (
              <ObjectLink graph={graph} id={match.targetScope.id} />
            ) : (
              <CheckField label={`No Target Scope matches. Create one for ${origin}, with a REST Interface`} checked={createScope} onChange={setCreateScope} />
            )}
          </dd>
          <dt>Interaction</dt>
          <dd>
            {match.interaction ? (
              <>
                <ObjectLink graph={graph} id={match.interaction.id} /> <span className="muted mono">{interactionSummary(match.interaction)}</span>
              </>
            ) : (
              <span className="stack">
                <span>
                  New: <span className="mono">{String((scaffold?.representation as Doc | undefined)?.method ?? parsed.request.method)} {String((scaffold?.representation as Doc | undefined)?.path ?? match.path)}</span>
                  {scaffold && <span className="muted"> · {((scaffold.representation as Doc).parameters as Doc[] | undefined)?.length ?? 0} parameters</span>}
                </span>
                {match.interfaces.length > 1 && (
                  <SelectField label="Interface" value={targetInterface} options={match.interfaces.map((i) => ({ value: i.id, label: i.name }))} onChange={setInterfaceId} />
                )}
                {match.interfaces.length === 1 && (
                  <span className="muted">
                    on <ObjectLink graph={graph} id={match.interfaces[0]!.id} />
                  </span>
                )}
                {match.targetScope && !match.interfaces.length && <span className="v-error">This Target Scope has no HTTP Interface. Add one first.</span>}
              </span>
            )}
          </dd>
          <dt>Observation</dt>
          <dd className="stack">
            <CheckField label="Record an Observation" checked={record} onChange={setRecord} />
            {record && (
              <span className="inline">
                <span className="muted">as</span>
                <SelectField label="State" value={stateRef} options={graph.states.map((s) => ({ value: s.id, label: s.name }))} onChange={setStateRef} />
                <span className="muted">disposition</span>
                <SelectField label="Disposition" value={effectiveDisposition} empty="not set" options={DISPOSITIONS} onChange={(v) => setDisposition(v as Disposition | undefined)} />
                {classified && !disposition && <small className="muted">{classified.reason}</small>}
              </span>
            )}
          </dd>
          <dt>Evidence</dt>
          <dd>
            <CheckField label={parsed.response ? "Store the request and response as evidence" : "Store the request as evidence"} checked={keepEvidence} disabled={!app.backend.saveExchange} onChange={setKeepEvidence} />
          </dd>
          {stateRef && record && <dd className="muted span">Inputs come from the request; the State supplies the session ({nameOf(graph, stateRef)}).</dd>}
        </dl>
      )}
    </Dialog>
  );
}

/** Scaffolds against the changeset's new Interface, which the graph does not hold yet. */
function scaffoldWith(set: Changeset, interfaceId: string, request: ParsedRequest, path: string, evidence?: string): Doc {
  const iface = set.upsert.find((d) => d.id === interfaceId)!;
  const graphWithInterface = { get: (id: string) => (id === interfaceId ? iface : set.graph.get(id)), application: set.graph.application } as unknown as Parameters<typeof scaffoldInteraction>[0];
  return scaffoldInteraction(graphWithInterface, interfaceId, request, path, evidence);
}
