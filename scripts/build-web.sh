#!/usr/bin/env bash
# Builds the public site into web-dist/ for a static host (Vercel): the landing (site/) at /, the React app's
# /check.html, /app.html (the onboarding, served at /app), /dashboard.html (served at /dashboard) and the hashed
# /assets/*, and the app's own index.html as sandbox.html, which vercel.json serves at /sandbox.
# The keeper stays on its own server; the app reaches it at VITE_KEEPER_URL (default: the Azure box's /api).
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build --prefix app
# Keep web-dist/.vercel (the Vercel project link); drop everything else, including the CLI's .env.local token.
mkdir -p web-dist && find web-dist -mindepth 1 -maxdepth 1 ! -name .vercel -exec rm -rf {} +
cp -r site/. web-dist/
rm -rf web-dist/.taste-skill web-dist/shots web-dist/tiles web-dist/.gitignore
cp app/dist/index.html web-dist/sandbox.html
# Both have a favicon.svg: the landing's is kept. The app's other files go in beside the landing's; a name both have would be a bug, so refuse rather than overwrite.
clash=$(cd app/dist && find . -type f ! -name index.html ! -name favicon.svg | while read -r f; do [[ -e "../../web-dist/$f" ]] && echo "$f"; done || true)
if [[ -n $clash ]]; then echo "app/dist and site/ both have: $clash" >&2; exit 1; fi
(cd app/dist && find . -type f ! -name index.html ! -name favicon.svg -exec cp --parents {} ../../web-dist/ \;)
cp deploy/vercel.json web-dist/vercel.json
# F-46: the advisor's one function, bundled with its dependencies (ANTHROPIC_API_KEY is a Vercel environment variable).
npx esbuild deploy/api/advise.ts --bundle --platform=node --format=esm --target=node20 --outfile=web-dist/api/advise.mjs   --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);" --log-level=warning
echo "deploy: cd web-dist && vercel deploy --prod   (linked to the talos project)"
echo "web-dist ready: $(find web-dist -type f | wc -l) files"
