// Entry for check.html: the address check on its own page until F-24 places it in the landing.
import "@fontsource/gloock/latin-400.css";
import "@fontsource/schibsted-grotesk/latin-400.css";
import "@fontsource/schibsted-grotesk/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "../tokens.css";
import "../app.css";
import "./check.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ShieldLogo } from "../ShieldLogo";
import { Check } from "./Check";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <header className="masthead">
      <ShieldLogo size={28} decorative />
      <a className="wordmark" href="./">
        Talos
      </a>
    </header>
    <main>
      <Check />
    </main>
  </StrictMode>,
);
