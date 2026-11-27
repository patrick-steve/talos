import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// check.html is the address check's own page; it imports the replay engine from ../sdk and the Oct 10 sample from
// ../sim/out, and the landing shows the README's SDK snippet, so the dev server may read those.
export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: ["index.html", "check.html"] } },
  server: { fs: { allow: [".", "../sdk", "../sim/out", "../README.md"] } },
});
