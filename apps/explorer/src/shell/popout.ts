import type { StoreApi } from "zustand/vanilla";
import { navigate } from "../routing";
import type { ChangeEvent, ExplorerState } from "../store/explorer";

/**
 * Keeps a detached pane window in step with the main window (plan 4.1). Both
 * windows share the route through a BroadcastChannel; the selection is part of
 * the route, so following the route follows the selection.
 */
export type RemoteCommand = "undo" | "redo" | "save";

type Message =
  | { type: "route"; hash: string; from: string }
  | { type: "closed"; pane: string; from: string }
  | { type: "hello"; from: string }
  | { type: "change"; event: ChangeEvent; slug: string; from: string }
  | { type: "compose"; slug: string; id: string; from: string }
  | { type: "command"; command: RemoteCommand; from: string };

const me = Math.random().toString(36).slice(2);

export function isPopout(): string | undefined {
  return new URLSearchParams(window.location.search).get("popout") ?? undefined;
}

/**
 * One channel per main window and the panes it detached: a pane window carries its
 * opener's id in the URL. Other tabs, with their own panes, never hear each other.
 * A reloaded main window starts a new channel; its old pane windows stop following.
 */
const channelName = () => `wasms-explorer-panes:${new URLSearchParams(window.location.search).get("session") ?? me}`;

const windows = new Map<string, Window>();

export function openPopout(pane: string): Window | null {
  const url = `${window.location.pathname}?popout=${encodeURIComponent(pane)}&session=${me}${window.location.hash}`;
  const opened = window.open(url, `wasms-${pane}`, "popup,width=520,height=860");
  if (opened) windows.set(pane, opened);
  return opened;
}

/** Closes a pane's window, if this window opened it. */
export function closePopout(pane: string): void {
  windows.get(pane)?.close();
  windows.delete(pane);
}

/** Mirrors route changes between windows. Returns a cleanup function. */
export function syncRoutes(onClosed?: (pane: string) => void, pane?: string): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(channelName());
  channel.onmessage = (event: MessageEvent<Message>) => {
    const m = event.data;
    if (m.from === me) return;
    if (m.type === "route") navigate(m.hash, { replace: true });
    else if (m.type === "closed") onClosed?.(m.pane);
    // A new pane window asks for the current route; the main window answers.
    else if (m.type === "hello" && !pane) post();
  };
  const post = () => channel.postMessage({ type: "route", hash: window.location.hash, from: me } satisfies Message);
  const closed = () => pane && channel.postMessage({ type: "closed", pane, from: me } satisfies Message);
  window.addEventListener("hashchange", post);
  window.addEventListener("pagehide", closed);
  // A pane window starting up must not push the route it was opened with: the main window may
  // have moved on (a new selection) while it loaded. It asks for the current route instead.
  if (pane) channel.postMessage({ type: "hello", from: me } satisfies Message);
  return () => {
    window.removeEventListener("hashchange", post);
    window.removeEventListener("pagehide", closed);
    channel.close();
  };
}

let forward: ((command: RemoteCommand) => void) | undefined;

/** In a pane window, sends undo, redo and save to the main window, which keeps the one edit history. */
export function remoteCommand(): ((command: RemoteCommand) => void) | undefined {
  return forward;
}

let forwardCompose: ((slug: string, id: string) => void) | undefined;

/** In a pane window, sends an object to the main window's Composer list. */
export function remoteCompose(): ((slug: string, id: string) => void) | undefined {
  return forwardCompose;
}

/**
 * Passes edits between windows (plan E2). A pane window loads the saved model from
 * storage, then receives the main window's unsaved changes and every edit after
 * that; its own edits go back the same way. Changes that arrive while the
 * application is still loading are applied once it is ready; changes to another
 * application are dropped. The main window runs undo, redo and save for its panes.
 */
export function syncChanges(store: StoreApi<ExplorerState>, main: boolean, onCommand?: (command: RemoteCommand) => void, onCompose?: (slug: string, id: string) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(channelName());
  let queue: Array<{ event: ChangeEvent; slug: string }> = [];
  const ready = () => store.getState().appStatus === "ready";
  const slug = () => store.getState().app?.summary.slug ?? "";
  const flush = () => {
    if (!ready() || !queue.length) return;
    const pending = queue;
    queue = [];
    for (const { event, slug: from } of pending) if (from === slug()) store.getState().applyRemote(event);
  };
  const post = (event: ChangeEvent) => channel.postMessage({ type: "change", event, slug: slug(), from: me } satisfies Message);
  if (!main) {
    forward = (command) => channel.postMessage({ type: "command", command, from: me } satisfies Message);
    forwardCompose = (slug, id) => channel.postMessage({ type: "compose", slug, id, from: me } satisfies Message);
  }
  const unsubscribe = store.subscribe((state, prev) => {
    if (state.appStatus === "ready" && prev.appStatus !== "ready") flush();
  });
  channel.onmessage = (message: MessageEvent<Message>) => {
    const m = message.data;
    if (m.from === me) return;
    if (m.type === "change") {
      queue.push({ event: m.event, slug: m.slug });
      flush();
    } else if (m.type === "command" && main) onCommand?.(m.command);
    else if (m.type === "compose" && main) onCompose?.(m.slug, m.id);
    else if (m.type === "hello" && main && ready()) {
      const pending = store.getState().pendingChanges();
      if (pending.upsert.length || pending.remove.length) post(pending);
    }
  };
  const off = store.getState().onChange(post);
  return () => {
    if (!main) forward = forwardCompose = undefined;
    off();
    unsubscribe();
    channel.close();
  };
}
