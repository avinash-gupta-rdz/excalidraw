/**
 * The entry of the self-hosted app, which has accounts and saved designs (see
 * self-hosted/README.md). `VITE_APP_SELF_HOSTED=true` builds it in place of
 * excalidraw.com's `../index.tsx`.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";

import { SelfHostedApp } from "./SelfHostedApp";

registerSW();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SelfHostedApp />
  </StrictMode>,
);
