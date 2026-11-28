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
# F-49: a landing value still waiting for real output is marked data-ph (and styled by a [data-ph] rule); never ship one.
if grep -q 'data-ph' web-dist/index.html; then echo "landing: placeholders left (data-ph); fill them with real output first" >&2; exit 1; fi
# F-47: the landing's six head stylesheets go out as one file, in the same order (one round trip before first paint
# instead of six). site/ keeps the kit's own files, so the tasteskill checker still reads what it shipped.
css=(system.css ui/cards.css motion/motion.css backgrounds/backgrounds.css layout/layout.css icons/icon.css)
for f in "${css[@]}"; do grep -q "<link rel=\"stylesheet\" href=\"assets/$f\">" web-dist/index.html || { echo "landing: no link to assets/$f" >&2; exit 1; }; done
for f in "${css[@]}"; do cat "web-dist/assets/$f"; echo; done > web-dist/assets/site.css
# Minified with lightningcss (Vite's own CSS tool, already installed with the app); no targets, so nothing is lowered.
(cd app && node -e '
  const fs = require("fs"), { transform } = require("lightningcss"), p = "../web-dist/assets/site.css";
  fs.writeFileSync(p, transform({ filename: "site.css", code: fs.readFileSync(p), minify: true }).code);
')
sed -i "s#<link rel=\"stylesheet\" href=\"assets/${css[0]}\">#<link rel=\"stylesheet\" href=\"assets/site.css\">#" web-dist/index.html
for f in "${css[@]:1}"; do sed -i "\#<link rel=\"stylesheet\" href=\"assets/$f\">#d" web-dist/index.html; done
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
