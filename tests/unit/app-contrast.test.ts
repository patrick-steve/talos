// WCAG AA contrast for every colour pair the app draws, computed from app/src/tokens.css (OKLCH -> sRGB). Reads files only.
// PAIRS is kept by hand: every new foreground/background pairing in app CSS must be added to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../../app/src/${path}`, import.meta.url), "utf8");
const css = read("tokens.css");

type Oklch = [l: number, c: number, h: number];

/** `--name: oklch(L% C H)` declarations from tokens.css. */
const base: Record<string, Oklch> = Object.fromEntries(
  [...css.matchAll(/--([\w-]+):\s*oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/g)].map((m) => [
    m[1],
    [Number(m[2]) / 100, Number(m[3]), Number(m[4])],
  ]),
);
/** Plus `--alias: var(--name)` colours, resolved; an alias whose target is missing is left out and fails below. */
const tokens: Record<string, Oklch> = { ...base };
for (const m of css.matchAll(/--([\w-]+):\s*var\(--([\w-]+)\)/g)) if (base[m[2]]) tokens[m[1]] = base[m[2]];

/** OKLCH -> OKLab -> linear sRGB, Ottosson's matrices: https://bottosson.github.io/posts/oklab/ */
function linear([L, C, H]: Oklch): number[] {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const toSrgb = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const rgb255 = (c: Oklch) => linear(c).map((x) => Math.round(clamp(toSrgb(clamp(x))) * 255));
const hexToRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** WCAG 2.x relative luminance and ratio: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance */
const luminance = (c: Oklch) => {
  const [r, g, b] = linear(c).map(clamp);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function ratio(fg: Oklch, bg: Oklch): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

// [foreground, background, minimum]: 4.5 for text, 3 for UI marks and large text (WCAG 1.4.3, 1.4.11).
const PAIRS: [string, string, number][] = [
  ...["surface", "raised"].flatMap((bg): [string, string, number][] => [
    ["text", bg, 4.5],
    ["text-2", bg, 4.5],
    ["open", bg, 4.5], // status words in F-22/F-23
    ["liq", bg, 4.5],
    ["fast", bg, 4.5],
    ["act", bg, 3], // CTA fill, gauge arc, pulse, focus ring: UI marks, never body text
  ]),
  ["act-ink", "act", 3], // the CTA label is 21px bold, WCAG large text; no ink reaches 4.5 on #2f6bff short of black
  // Chart strokes and markers (the open, liq and act markers are covered above). Marker glyphs are --surface on the
  // marker fill, the same pair reversed.
  ...["surface", "raised"].flatMap((bg) =>
    ["stroke-price", "stroke-liq", "stroke-act", "chart-axis"].map((fg): [string, string, number] => [fg, bg, 3]),
  ),
  // Form: the field boundary and the focus ring are UI marks (1.4.11); placeholder and error are text. The caveat is
  // --text, already above.
  ...["surface", "raised"].flatMap((bg): [string, string, number][] => [
    ["field-border", bg, 3],
    ["focus", bg, 3],
    ["error", bg, 4.5],
  ]),
  ["placeholder", "field-bg", 4.5],
  ["error", "field-bg", 4.5],
];
// Ring tracks and faint rules sit behind marks that carry the meaning, so they are decorative (no minimum).
const DECORATIVE = ["line", "rule", "chart-rule"];

test("tokens.css declares every role the pair table and the decorative list name", () => {
  for (const name of [...PAIRS.flatMap(([f, b]) => [f, b]), ...DECORATIVE]) assert.ok(tokens[name], `--${name}`);
});

test("the parser reads every colour token, so none skips the gamut and black/white checks", () => {
  const colours = [...css.matchAll(/^\s*--([\w-]+):/gm)]
    .map((m) => m[1])
    .filter((n) => !/^(font|step|space|dur|ease|radius|measure|stroke-w|dash|pulse|focus-w)\b/.test(n));
  assert.deepEqual(colours.sort(), Object.keys(tokens).sort());
});

test("hex comments in tokens.css and the specimen's hexes match the tokens", () => {
  const hexOf = (name: string) =>
    "#" +
    rgb255(tokens[name])
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
  for (const m of css.matchAll(/--([\w-]+):\s*oklch\([^)]*\);\s*\/\*\s*(#[0-9a-f]{6})/g)) {
    assert.equal(hexOf(m[1]), m[2], `tokens.css --${m[1]}`);
  }
  const specimen = [...read("App.tsx").matchAll(/\["--([\w-]+)", "[^"]*", "(#[0-9a-f]{6})"\]/g)];
  assert.equal(specimen.length, Object.keys(base).length - 1, "the specimen lists every base colour but --act-ink");
  for (const m of specimen) assert.equal(hexOf(m[1]), m[2], `App.tsx --${m[1]}`);
});

test("the CTA stays WCAG large text, which the 3:1 act-ink row depends on", () => {
  assert.match(read("app.css"), /\.cta \{\s*font: 700 var\(--step-1\)/);
});

const app = read("app.css");
/** The body of the first rule whose selector line is `selector`, alone or as one line of a selector list. */
const rule = (selector: string) => {
  const i = Math.max(app.indexOf(`\n${selector} {`), app.indexOf(`\n${selector},`), app.indexOf(`,\n${selector} {`));
  assert.ok(i >= 0, `app.css has no "${selector}" rule`);
  return app.slice(i, app.indexOf("}", i));
};

test("CSS guards: caveats are legible, the pulse ends, focus is sand outside the element", () => {
  assert.doesNotMatch(rule(".caveat"), /--step--1/);
  const pulse = rule(".gauge .pulse");
  assert.doesNotMatch(pulse, /infinite/);
  assert.match(pulse, /var\(--dur-pulse\)[^;]*var\(--pulse-count\)/);
  // WCAG 2.2.2 exempts motion that lasts 5 s or less, so beats x duration stays at or under that.
  const ms = Number(/--dur-pulse: (\d+)ms/.exec(css)?.[1]);
  const beats = Number(/--pulse-count: (\d+)/.exec(css)?.[1]);
  assert.ok(ms > 0 && beats > 0 && ms * beats <= 5000, `pulse runs ${ms * beats}ms, needs <= 5000ms`);
  assert.ok(rule(".field input.is-focus").includes("var(--focus)"), "the specimen's focus state shares the rule");
  const focus = rule(":focus-visible");
  assert.match(focus, /outline: var\(--focus-w\) solid var\(--focus\)/);
  assert.doesNotMatch(focus, /--act/);
  // Sand on blue is under 3:1, so the ring must sit on the ground around a blue button, never on it.
  assert.ok(Number(/outline-offset: (\d+)px/.exec(focus)?.[1]) >= 2, "outline-offset >= 2px");
  const reduced = app.slice(app.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.ok(reduced.includes(".pulse"), "reduced motion stills the pulse");
  // The chart's end frame is forced in code, not CSS: PriceChart reads the media query and draws progress 1.
  const chart = read("PriceChart.tsx");
  assert.match(chart, /prefers-reduced-motion: reduce[\s\S]*\? 1 :/);
});

test("CSS guards: no landing or check rule turns a caveat into fine print or the rail into faint text", () => {
  for (const file of ["app.css", "landing/landing.css", "check/check.css"]) {
    const src = read(file);
    // Every rule whose selector names a caveat class: never --step--1, never --text-2 (DESIGN.md section 3).
    for (const m of src.matchAll(/([^{}]*caveat[^{}]*)\{([^}]*)\}/g)) {
      assert.doesNotMatch(m[2], /--step--1|--text-2/, `${file}: "${m[1].trim()}" dims or shrinks a caveat`);
    }
  }
  // The scene rail's numbers are text on buttons, so every state is a 4.5:1 token (text-2 on surface, in PAIRS).
  const landing = read("landing/landing.css");
  for (const m of landing.matchAll(/(\.story-mark[^{}]*)\{([^}]*)\}/g)) {
    const c = /(?:^|\s|;)color:\s*var\(--([\w-]+)\)/.exec(m[2])?.[1];
    if (c) assert.ok(["text", "text-2"].includes(c), `"${m[1].trim()}" colours the rail --${c}`);
  }
});

test("--error is a hue well apart from --liq, so an input error never reads as liquidated", () => {
  const gap = Math.abs(tokens.error[2] - tokens.liq[2]) % 360;
  assert.ok(Math.min(gap, 360 - gap) >= 40, `hue gap ${gap}`);
});

test("DESIGN.md names every token in tokens.css", () => {
  const doc = readFileSync(new URL("../../docs/design/DESIGN.md", import.meta.url), "utf8");
  for (const m of css.matchAll(/^\s*(--[\w-]+):/gm)) assert.ok(doc.includes(`\`${m[1]}\``), m[1]);
});

test("every text/background and status/background pair meets WCAG AA", () => {
  for (const [fg, bg, min] of PAIRS) {
    const r = ratio(tokens[fg], tokens[bg]);
    assert.ok(r >= min, `--${fg} on --${bg}: ${r.toFixed(2)}:1, needs ${min}:1`);
  }
});

test("every token is inside the sRGB gamut and none is pure black or white", () => {
  for (const [name, c] of Object.entries(tokens)) {
    for (const x of linear(c)) assert.ok(x >= -1e-4 && x <= 1 + 1e-4, `--${name} out of gamut: ${x}`);
    const hex = rgb255(c).join(",");
    assert.ok(hex !== "0,0,0" && hex !== "255,255,255", `--${name} is pure black or white`);
  }
});

test("the brand anchors round-trip to their hex within 1/255 per channel", () => {
  for (const [name, hex] of [
    ["surface", "#1e1e1c"],
    ["text", "#d8cbb3"],
    ["act", "#2f6bff"],
  ]) {
    const got = rgb255(tokens[name]);
    hexToRgb(hex).forEach((want, i) => assert.ok(Math.abs(got[i] - want) <= 1, `--${name}: ${got} vs ${hex}`));
  }
});

test("converter guard: black on white is 21:1 and white round-trips", () => {
  assert.equal(ratio([0, 0, 0], [1, 0, 0]).toFixed(2), "21.00");
  assert.deepEqual(rgb255([1, 0, 0]), [255, 255, 255]);
});
