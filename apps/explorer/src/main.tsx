import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { PopoutApp } from "./App";
import "./design/fonts";
import "./design/tokens.css";
import "./design/base.css";
import { isPopout } from "./shell/popout";

const pane = isPopout();

createRoot(document.getElementById("root")!).render(<StrictMode>{pane ? <PopoutApp pane={pane} /> : <App />}</StrictMode>);
