// Entry for dashboard.html (/dashboard): the trader's dashboard, inside the Solana wallet layer's provider, in the
// terminal's look.
import "../tokens.css";
import "../sandbox/terminal.css";
import "../onboard/onboard.css";
import "./dashboard.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Dashboard } from "./Dashboard";
import { SolanaProvider } from "../onboard/solana-port";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SolanaProvider>
      <Dashboard />
    </SolanaProvider>
  </StrictMode>,
);
