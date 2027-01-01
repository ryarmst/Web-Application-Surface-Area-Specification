import type { StateStorage } from "zustand/middleware";
import { servedLocally } from "../backends/server";

/**
 * Where explorer settings (pane layouts, saved filters and graph views) are kept:
 * this browser's localStorage, or, under `wasms serve`, the workspace's
 * `.wasms/settings/` folder (plan D8), so they travel with the workspace.
 */
const local = servedLocally();
const cache = new Map<string, string>();
let release: () => void = () => {};
/** Settles once the server's settings are read; persisted stores wait for it before hydrating. */
const loaded = new Promise<void>((resolve) => (release = resolve));
let ready = false;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** The setting's file name on disk: `wasms-explorer-layout` → `.wasms/settings/explorer-layout.json`. */
const fileName = (key: string) => key.replace(/^wasms-/, "");

/** Reads the named settings from the server. Call after signing in; later reads come from memory. */
export async function loadServerSettings(keys: string[]): Promise<void> {
  try {
    await Promise.all(
      keys.map(async (key) => {
        const res = await fetch(`/api/settings/${fileName(key)}`, { credentials: "same-origin" });
        // 204: first use with this workspace, so start from what this browser had.
        if (res.ok && res.status !== 204) cache.set(key, JSON.stringify(await res.json()));
        else if (res.status === 204 && localStorage.getItem(key)) cache.set(key, localStorage.getItem(key)!);
      }),
    );
  } finally {
    ready = true;
    release();
  }
}

function write(key: string, keepalive = false) {
  timers.delete(key);
  void fetch(`/api/settings/${fileName(key)}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: cache.get(key) ?? "null",
    // Lets the request finish after the page has gone.
    keepalive,
  }).catch(() => {});
}

function writeSoon(key: string) {
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => write(key), 400),
  );
}

// A change made just before reloading or closing the page is written as the page goes.
if (local && typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const [key, timer] of timers) {
      clearTimeout(timer);
      write(key, true);
    }
  });
}

export const settingsStorage: StateStorage = local
  ? {
      getItem: (key) => loaded.then(() => cache.get(key) ?? null),
      setItem: (key, value) => {
        // Before the server's settings arrive, a write would replace them with defaults.
        if (!ready || cache.get(key) === value) return;
        cache.set(key, value);
        writeSoon(key);
      },
      removeItem: (key) => {
        cache.delete(key);
        writeSoon(key);
      },
    }
  : {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      removeItem: (key) => localStorage.removeItem(key),
    };

/** Keys of persisted stores whose settings live on the server. */
export const SERVER_SETTINGS = ["wasms-explorer-layout"];
