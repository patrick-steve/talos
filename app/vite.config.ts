import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// check.html is the address check's own page, app.html the onboarding (/app) and dashboard.html the dashboard
// (/dashboard). The check imports the replay engine from ../sdk and the Oct 10 sample from ../sim/out, and the landing
// shows the README's SDK snippet, so the dev server may read those. The Solana module (src/solana) imports the SDK's
// instruction builders from ../sdk too: dedupe resolves their @solana/* and buffer imports to the app's own copies, so
// the wallet adapter and the SDK share one PublicKey class.
export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ["@solana/web3.js", "@solana/spl-token", "buffer"] },
  build: { rollupOptions: { input: ["index.html", "check.html", "app.html", "dashboard.html"] } },
  server: { fs: { allow: [".", "../sdk", "../sim/out", "../README.md"] } },
});
