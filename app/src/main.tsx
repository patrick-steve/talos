// Entry: loads only the font files the app uses (latin subset) and the tokens; renders the landing, the sandbox at
// /sandbox, or the design specimen at #specimen.
import "@fontsource/gloock/latin-400.css";
import "@fontsource/schibsted-grotesk/latin-400.css";
import "@fontsource/schibsted-grotesk/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "./tokens.css";
import "./app.css";
import { StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Landing } from "./landing/Landing";
import { Sandbox } from "./sandbox/Sandbox";

const onHash = (cb: () => void) => {
  addEventListener("hashchange", cb);
  return () => removeEventListener("hashchange", cb);
};

function Root() {
  const specimen = useSyncExternalStore(onHash, () => location.hash === "#specimen");
  // Links to /sandbox are plain <a>, so the path only changes with a page load; the server falls back to index.html.
  if (location.pathname.replace(/\/$/, "") === "/sandbox") return <Sandbox />;
  return specimen ? <App /> : <Landing />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
