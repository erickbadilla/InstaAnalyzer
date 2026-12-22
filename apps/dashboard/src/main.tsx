import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app/App";
import "./lib/api"; // registers the session token from the URL before render
import { registerServiceWorker } from "./lib/pwa";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// PWA: register the service worker (no-op outside a secure context; the
// dashboard works fully without it).
registerServiceWorker();
