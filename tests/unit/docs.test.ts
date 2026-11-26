// Docs drift checks: links resolve, the docs index is complete, README facts match the code. Reads files only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

/** Relative link targets of `](...)` in a markdown file, resolved from its folder; web links and anchors dropped. */
function links(file: string): string[] {
  return [...read(file).matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1].split("#")[0])
    .filter((t) => t && !/^(https?|mailto):/.test(t))
    .map((t) => resolve(ROOT, dirname(file), t));
}

const broken = (file: string) => links(file).filter((p) => !existsSync(p));

test("docs/README.md links every topic doc and PRD, and every link resolves", () => {
  const linked = new Set(links("docs/README.md"));
  const docs = readdirSync(join(ROOT, "docs")).filter((f) => f.endsWith(".md") && f !== "README.md");
  const prds = readdirSync(join(ROOT, "docs/prd")).filter((f) => /^F-\d+.*\.md$/.test(f));
  const all = [...docs.map((f) => join(ROOT, "docs", f)), ...prds.map((f) => join(ROOT, "docs/prd", f))];
  assert.deepEqual(
    all.filter((p) => !linked.has(p)),
    [],
  );
  assert.deepEqual(broken("docs/README.md"), []);
});

test("every relative link in README.md and docs/security-model.md resolves", () => {
  for (const f of ["README.md", "docs/security-model.md"]) assert.deepEqual(broken(f), [], f);
});

test("README program ID equals declare_id! and every npm run it names is a script", () => {
  const readme = read("README.md");
  const id = /declare_id!\("(\w+)"\)/.exec(read("programs/talos/src/lib.rs"))?.[1];
  assert.ok(id && readme.includes(`\`${id}\``), "program ID in README");
  const scripts = Object.keys(JSON.parse(read("package.json")).scripts);
  const named = [...readme.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
  assert.ok(named.length > 0);
  assert.deepEqual(
    named.filter((n) => !scripts.includes(n)),
    [],
  );
});

test("no prototype names in README.md or docs/*.md (PRDs record the rename on purpose)", () => {
  const files = [
    "README.md",
    ...readdirSync(join(ROOT, "docs"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => `docs/${f}`),
  ];
  for (const f of files) assert.doesNotMatch(read(f), /Soterp|soterp|margin_reserve|Margin Reserve/, f);
});
