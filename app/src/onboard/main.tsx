// Entry for app.html (/app): the onboarding, inside the Solana wallet layer's provider, in the terminal's look.
import "../tokens.css";
import "../sandbox/terminal.css";
import "./onboard.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Onboard } from "./Onboard";
import { SolanaProvider } from "./solana-port";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SolanaProvider>
      <Onboard />
    </SolanaProvider>
  </StrictMode>,
);
