import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { PopoutApp } from "./App";
import { ServerError, servedLocally, signIn } from "./backends/server";
import "./design/fonts";
import "./design/tokens.css";
import "./design/base.css";
import { isPopout } from "./shell/popout";
import { loadServerSettings, SERVER_SETTINGS } from "./store/settings";

const root = createRoot(document.getElementById("root")!);

/** Shown when the page was opened without the address `wasms serve` printed. */
function SignInNeeded({ message }: { message?: string }) {
  return (
    <main className="sign-in-needed">
      <h1>Not signed in</h1>
      {message && <p>{message}</p>}
      <p>
        Open the address that <code>wasms serve</code> printed in its terminal. It signs this browser in once; after that, reloading the page keeps you signed in until the server stops.
      </p>
    </main>
  );
}

async function start() {
  if (servedLocally()) {
    try {
      await signIn();
    } catch (err) {
      // A 401 only means there is no session yet; anything else (a used token, a stopped server) is worth showing.
      const quiet = err instanceof ServerError && err.status === 401;
      root.render(<SignInNeeded message={quiet ? undefined : err instanceof Error ? err.message : String(err)} />);
      // Pasting the printed address into this tab changes only the hash, which does not reload the page.
      const retry = () => {
        if (!window.location.hash.startsWith("#auth=")) return;
        window.removeEventListener("hashchange", retry);
        void start();
      };
      window.addEventListener("hashchange", retry);
      return;
    }
    await loadServerSettings(SERVER_SETTINGS);
  }
  const pane = isPopout();
  root.render(<StrictMode>{pane ? <PopoutApp pane={pane} /> : <App />}</StrictMode>);
}

void start();
