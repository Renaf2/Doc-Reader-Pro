// Build 100 % local : esbuild + copie des ressources de pdf.js (polices, cmaps, wasm).
import { build, context } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const args = new Set(process.argv.slice(2));
const out = args.has("--android") ? "../app/src/main/assets/www" : "dist";
const pdfRoot = join(require.resolve("pdfjs-dist/package.json"), "..");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  entryPoints: { app: "src/main.ts" },
  bundle: true,
  format: "esm",
  target: ["chrome90"],
  outdir: out,
  minify: !args.has("--dev") && !args.has("--watch"),
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
  loader: { ".css": "css" },
};

if (args.has("--watch")) {
  const ctx = await context(common);
  await ctx.watch();
  console.log("watching…");
} else {
  await build(common);
}

// Worker pdf.js (build « legacy » : compatible WebView Android anciennes)
const legacy = join(pdfRoot, "legacy/build");
cpSync(join(legacy, "pdf.worker.min.mjs"), join(out, "pdf.worker.min.js"));
for (const d of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  if (existsSync(join(pdfRoot, d))) cpSync(join(pdfRoot, d), join(out, "pdfjs", d), { recursive: true });
}
cpSync("public", out, { recursive: true });

// Liste des fichiers pour le service worker (version web / PWA)
function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(out)
  .map((p) => "./" + relative(out, p).replaceAll("\\", "/"))
  .filter((p) => p !== "./sw.js" && !p.endsWith(".map"));
const version = Date.now().toString(36);
const sw = readFileSync("src/sw.template.js", "utf8")
  .replace("__VERSION__", version)
  .replace("__FILES__", JSON.stringify(files));
writeFileSync(join(out, "sw.js"), sw);
console.log(`OK → ${out} (${files.length} fichiers)`);
