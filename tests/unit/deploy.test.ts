// Keeper deploy files (scripts/deploy-keeper.sh, deploy/): syntax, no key leaves the dev machine, unit, proxy and app.
// Reads files only, except `bash -n`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const SCRIPT = "scripts/deploy-keeper.sh";
const script = read(SCRIPT);
const unit = read("deploy/talos-keeper.service");
const caddy = read("deploy/Caddyfile.template");
const noBash = spawnSync("bash", ["--version"]).status !== 0;

test("bash -n accepts the deploy script", { skip: noBash && "no bash on PATH" }, () => {
  const r = spawnSync("bash", ["-n", SCRIPT], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("the script fails fast, ships git archive HEAD and never names the deployer key or scp", () => {
  assert.match(script, /^set -euo pipefail$/m);
  assert.match(script, /git archive --format=tar HEAD \|/);
  assert.doesNotMatch(script, /id\.json|\bscp\b/);
  // The only key paths are server side: the adopted hand-setup key and /opt/talos/keys.
  const rest = script.replace(/\$home\/keys\/keeper-devnet\.json/g, "").replace(/\/opt\/talos\/keys\b/g, "");
  assert.doesNotMatch(rest, /keys\//);
});

test("the unit runs tsx keeper/src/main.ts as talos with both env keys and Restart=always", () => {
  assert.match(unit, /^User=talos$/m);
  assert.doesNotMatch(unit, /User=root/);
  assert.match(unit, /^ExecStart=\S*tsx keeper\/src\/main\.ts$/m);
  assert.match(unit, /^Environment=KEEPER_CONFIG=\S+$/m);
  assert.match(unit, /^Environment=KEEPER_KEYPAIR_PATH=\S+$/m);
  assert.match(unit, /^Restart=always$/m);
});

test("the Caddyfile proxies /api/* to the default eventsPort unbuffered, with the placeholder the script fills", () => {
  const port = /posInt\("eventsPort", c\.eventsPort, (\d+)\)/.exec(read("keeper/src/config.ts"))?.[1];
  assert.ok(port, "eventsPort default in keeper/src/config.ts");
  // handle_path strips the prefix, so the keeper still serves /events and /crash.
  assert.match(
    caddy,
    new RegExp(`handle_path /api/\\* \\{\\s+reverse_proxy 127\\.0\\.0\\.1:${port} \\{\\s+flush_interval -1`),
  );
  const placeholder = /sed "s\/([^/]+)\//.exec(script)?.[1];
  assert.equal(placeholder, "{{HOST}}");
  assert.match(caddy, /^\{\{HOST\}\} \{$/m);
});

test("/ is the static landing, /sandbox and the app's own files the built app, built before the swap-in", () => {
  assert.match(caddy, /handle \/sandbox\* \{\s+root \* \/opt\/talos\/app\/app\/dist\s+rewrite \* \/index\.html/);
  assert.match(
    caddy,
    /@app \{\s+not path \/ \/index\.html \/favicon\.svg\s+file \{\s+root \/opt\/talos\/app\/app\/dist/,
  );
  assert.match(caddy, /handle \{\s+root \* \/opt\/talos\/app\/site\s+try_files \{path\} \/index\.html\s+file_server/);
  assert.match(caddy, /handle \/\.taste-skill\/\* \{\s+respond 404/);
  const ci = script.indexOf("npm ci --prefix app");
  const build = script.indexOf("npm run build --prefix app");
  assert.ok(ci > 0 && build > ci, "npm ci, then the build, for app/");
  assert.ok(build < script.indexOf("mv /opt/talos/app.new /opt/talos/app"), "built before the swap-in");
});

test("/app is the onboarding page on both hosts: Caddy rewrites to app.html, Vercel too, and vite builds it", () => {
  assert.match(
    caddy,
    /@onboard path \/app \/app\/\*\s+handle @onboard \{\s+root \* \/opt\/talos\/app\/app\/dist\s+rewrite \* \/app\.html/,
  );
  const vercel = JSON.parse(read("deploy/vercel.json")) as { rewrites: { source: string; destination: string }[] };
  const to = Object.fromEntries(vercel.rewrites.map((r) => [r.source, r.destination]));
  assert.equal(to["/app"], "/app.html");
  assert.equal(to["/app/:path*"], "/app.html", "deep links, as Caddy's /app/*");
  assert.equal(to["/sandbox"], "/sandbox.html");
  const web = read("scripts/build-web.sh");
  assert.match(web, /cp app\/dist\/index\.html web-dist\/sandbox\.html/, "index.html no longer takes app.html's name");
  assert.match(read("app/vite.config.ts"), /input: \[[^\]]*"app\.html"/);
});

test("/dashboard is the dashboard page on both hosts, built by vite and copied by build-web.sh", () => {
  assert.match(
    caddy,
    /@dashboard path \/dashboard \/dashboard\/\*\s+handle @dashboard \{\s+root \* \/opt\/talos\/app\/app\/dist\s+rewrite \* \/dashboard\.html/,
  );
  // Its handle comes before the catch-all file and landing handles, so /dashboard never falls through to site/.
  assert.ok(caddy.indexOf("handle @dashboard") < caddy.indexOf("handle @app"));
  const vercel = JSON.parse(read("deploy/vercel.json")) as { rewrites: { source: string; destination: string }[] };
  const to = Object.fromEntries(vercel.rewrites.map((r) => [r.source, r.destination]));
  for (const src of ["/dashboard", "/dashboard/", "/dashboard/:path*"]) assert.equal(to[src], "/dashboard.html", src);
  assert.match(read("app/vite.config.ts"), /input: \[[^\]]*"dashboard\.html"/);
  assert.match(read("app/dashboard.html"), /src="\/src\/dashboard\/main\.tsx"/);
  // build-web.sh copies every built file but index.html and favicon.svg, so dashboard.html reaches web-dist/.
  assert.match(
    read("scripts/build-web.sh"),
    /find \. -type f ! -name index\.html ! -name favicon\.svg -exec cp --parents/,
  );
});
