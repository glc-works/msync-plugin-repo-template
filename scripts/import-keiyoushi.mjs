#!/usr/bin/env node
/**
 * Generic converter CLI: transforms Keiyoushi-compatible multisrc overrides (or a custom JSON manifest)
 * into validated MSync non-APK `.msync-src.json` plugin bundles.
 *
 * Supported multisrc families:
 *   mangathemesia, madara, heancms, iken, mangabox
 *
 * Examples:
 *   node scripts/import-keiyoushi.mjs --source-dir /path/to/extensions-source --langs id,en --templates mangathemesia,madara,heancms,mangabox
 *   node scripts/import-keiyoushi.mjs --manifest my-sources.json --out-dir plugins
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePluginBundle } from "./build-repo.mjs";
import {
  SUPPORTED_TEMPLATES,
  buildPluginFromTemplate,
  slugifyPluginId,
} from "./templates.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_DIR = path.resolve(__dirname, "..", "plugins");

// Overrides using native Android/JVM decryptors, JS runtimes, or custom page parsers
// cannot be safely expressed in declarative Tier-1/Tier-2 JSON and are skipped cleanly.
const UNSUPPORTED_OVERRIDE_MARKERS = [
  "QuickJs",
  "Duktape",
  "Bitmap",
  "Canvas",
  "WebView",
  "override fun pageListParse",
  "override fun imageIntercept",
  "unscramble",
  "Cipher.getInstance",
  "CryptoAES",
];

function walkFiles(dir, predicate, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, acc);
    } else if (predicate(full)) {
      acc.push(full);
    }
  }
  return acc;
}

/**
 * Extracts the balanced argument substring inside `: ThemeName(...)` while respecting
 * quoted string literals and nested calls like `SimpleDateFormat("...", Locale.US)`.
 */
function extractConstructorArgs(kotlinText) {
  const headerRe = /:\s*(?:MangaThemesia|Madara|HeanCms|Iken|MangaBox)\s*\(/m;
  const headerMatch = headerRe.exec(kotlinText);
  if (!headerMatch) return null;
  let i = headerMatch.index + headerMatch[0].length;
  let depth = 1;
  let inString = false;
  let escaped = false;
  const start = i;
  for (; i < kotlinText.length; i++) {
    const ch = kotlinText[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return kotlinText.slice(start, i);
      }
    }
  }
  return null;
}

function extractKotlinPropertyOverrides(kotlinText, argsRaw, tpl, baseUrl, stringLiterals = []) {
  const mangaUrlDirMatch =
    argsRaw.match(/mangaUrlDirectory\s*=\s*"([^"]+)"/) ||
    kotlinText.match(/override\s+val\s+mangaUrlDirectory\s*=\s*"([^"]+)"/) ||
    (tpl === "mangathemesia"
      ? stringLiterals
          .filter((s) => s.startsWith("/") && !s.startsWith("//"))
          .map((s) => [s, s])[0]
      : null);
  const mangaSubStringMatch = kotlinText.match(
    /override\s+val\s+mangaSubString\s*=\s*"([^"]+)"/,
  );
  const apiUrlMatch =
    argsRaw.match(/apiUrl\s*=\s*"(https:\/\/[^"]+)"/) ||
    kotlinText.match(/override\s+val\s+apiUrl\s*=\s*"(https:\/\/[^"]+)"/) ||
    (tpl === "heancms" || tpl === "iken"
      ? stringLiterals
          .filter((s) => s.startsWith("https://") && s !== baseUrl)
          .map((s) => [s, s])[0]
      : null);
  const disableAjax =
    /override\s+val\s+useNewChapterEndpoint\s*=\s*false/.test(kotlinText);
  return {
    mangaUrlDirectory: mangaUrlDirMatch ? mangaUrlDirMatch[1] : undefined,
    mangaSubString: mangaSubStringMatch ? mangaSubStringMatch[1] : undefined,
    apiUrl: apiUrlMatch ? apiUrlMatch[1] : undefined,
    disableAjax,
  };
}

/**
 * Parses a single Keiyoushi multisrc Kotlin override file into a normalized source descriptor.
 * Returns `{ ok: true, spec }` or `{ ok: false, reason }`.
 */
export function parseMultisrcKotlinOverride(kotlinText, templateName, gradleInfo = {}) {
  const tpl = String(templateName || "").trim().toLowerCase();
  if (!SUPPORTED_TEMPLATES.includes(tpl)) {
    return { ok: false, reason: `unsupported-template:${tpl}` };
  }

  for (const marker of UNSUPPORTED_OVERRIDE_MARKERS) {
    if (kotlinText.includes(marker)) {
      return { ok: false, reason: `custom-logic:${marker}` };
    }
  }

  // Match constructor call like:
  // class Foo : MangaThemesia("Site Name", "https://site.example", "id", "/komik", SimpleDateFormat("...", Locale.US))
  // class Bar : Madara("Site Name", "https://site.example", "en")
  // class Baz : HeanCms("Site Name", "https://site.example", "en", "https://api.site.example")
  const argsRaw = extractConstructorArgs(kotlinText);
  if (argsRaw === null) {
    return { ok: false, reason: "no-standard-constructor" };
  }

  // Extract top-level string literals only (depth 0) so strings inside nested calls
  // like SimpleDateFormat("MMM dd, yyyy", Locale.US) aren't mistaken for constructor args.
  const stringLiterals = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let strStart = -1;
  for (let i = 0; i < argsRaw.length; i++) {
    const ch = argsRaw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        if (depth === 0) {
          stringLiterals.push(argsRaw.slice(strStart, i).replace(/\\"/g, '"'));
        }
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      strStart = i + 1;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    }
  }

  const namedArg = (key) => {
    const re = new RegExp(`${key}\\s*=\\s*"((?:\\\\.|[^"\\\\])*)"`);
    const found = argsRaw.match(re);
    return found ? found[1].replace(/\\"/g, '"') : null;
  };

  const name = namedArg("name") || gradleInfo.extName || stringLiterals[0] || "";
  const baseUrl =
    namedArg("baseUrl") ||
    stringLiterals.find((s) => s.startsWith("https://")) ||
    "";
  const lang =
    namedArg("lang") ||
    stringLiterals.find((s) => /^[a-z]{2}(?:-[a-zA-Z]{2,4})?$|^all$/.test(s)) ||
    "en";

  if (!name.trim() || !baseUrl.startsWith("https://")) {
    return { ok: false, reason: "missing-name-or-https-baseUrl" };
  }

  const overrides = extractKotlinPropertyOverrides(
    kotlinText,
    argsRaw,
    tpl,
    baseUrl,
    stringLiterals,
  );

  const isNsfw = Boolean(gradleInfo.isNsfw);
  const version = gradleInfo.version || "1.0.0";

  return {
    ok: true,
    spec: {
      template: tpl,
      pluginId: slugifyPluginId(lang, name),
      name: name.trim(),
      baseUrl: baseUrl.trim().replace(/\/+$/, ""),
      lang: lang.trim().toLowerCase(),
      isNsfw,
      version,
      mangaUrlDirectory: overrides.mangaUrlDirectory,
      mangaSubString: overrides.mangaSubString,
      apiUrl: overrides.apiUrl,
      useAjaxChapters: !overrides.disableAjax,
    },
  };
}

function parseBuildGradle(siteDir) {
  const groovyPath = path.join(siteDir, "build.gradle");
  const ktsPath = path.join(siteDir, "build.gradle.kts");
  const target = fs.existsSync(ktsPath) ? ktsPath : groovyPath;
  if (!fs.existsSync(target)) return {};
  const text = fs.readFileSync(target, "utf8");
  const extName =
    text.match(/(?:extName|name)\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const extVersionCode =
    text.match(/(?:extVersionCode|versionCode)\s*=\s*(\d+)/)?.[1];
  const baseUrl =
    text.match(/baseUrl\s*=\s*['"](https:\/\/[^'"]+)['"]/)?.[1];
  const lang =
    text.match(/\blang\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const theme =
    text.match(/\btheme\s*=\s*['"]([^'"]+)['"]/)?.[1]?.toLowerCase();
  const isNsfw =
    /isNsfw\s*=\s*true/.test(text) || /contentWarning\s*=\s*['"]?nsfw/i.test(text);
  return {
    extName,
    baseUrl,
    lang,
    theme,
    version: extVersionCode ? `1.0.${extVersionCode}` : "1.0.0",
    isNsfw,
  };
}

export function importFromKeiyoushiSourceDir({
  sourceDir,
  outDir = DEFAULT_OUT_DIR,
  templates = SUPPORTED_TEMPLATES,
  langs = null,
  includeNsfw = false,
  cleanOut = false,
}) {
  const allowedTemplates = new Set(templates.map((t) => t.trim().toLowerCase()));
  const allowedLangs = langs ? new Set(langs.map((l) => l.trim().toLowerCase())) : null;

  const overridesRoot = path.join(sourceDir, "multisrc", "overrides");
  const srcRoot = path.join(sourceDir, "src");
  if (!fs.existsSync(overridesRoot) && !fs.existsSync(srcRoot)) {
    throw new Error(`Expected multisrc/overrides or src directory under ${sourceDir}`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  if (cleanOut) {
    for (const f of fs.readdirSync(outDir)) {
      if (f.endsWith(".msync-src.json")) {
        fs.unlinkSync(path.join(outDir, f));
      }
    }
  }

  const report = { converted: [], skipped: [] };
  const seenIds = new Set();

  const emitSpec = (siteLabel, spec) => {
    if (spec.isNsfw && !includeNsfw) {
      report.skipped.push({ site: siteLabel, reason: "nsfw-filtered" });
      return;
    }
    if (allowedLangs && !allowedLangs.has(spec.lang)) {
      report.skipped.push({ site: siteLabel, reason: `lang-filtered:${spec.lang}` });
      return;
    }

    let pluginId = spec.pluginId;
    if (seenIds.has(pluginId)) {
      pluginId = `${pluginId}-${spec.template}`.slice(0, 64);
    }
    if (seenIds.has(pluginId)) return;
    seenIds.add(pluginId);

    try {
      const bundle = buildPluginFromTemplate(spec.template, { ...spec, pluginId });
      const filename = `${pluginId}.msync-src.json`;
      validatePluginBundle(bundle, filename);
      fs.writeFileSync(
        path.join(outDir, filename),
        `${JSON.stringify(bundle, null, 2)}\n`,
        "utf8",
      );
      report.converted.push({
        pluginId,
        name: bundle.manifest.name,
        lang: bundle.manifest.lang,
        template: spec.template,
        isNsfw: bundle.manifest.isNsfw,
        file: filename,
      });
    } catch (err) {
      report.skipped.push({
        site: siteLabel,
        reason: `validation-failed:${err.message}`,
      });
    }
  };

  // 1. Legacy multisrc/overrides/<template>/<site>/
  if (fs.existsSync(overridesRoot)) {
    for (const tpl of allowedTemplates) {
      const tplDir = path.join(overridesRoot, tpl);
      if (!fs.existsSync(tplDir)) continue;

      for (const siteEntry of fs.readdirSync(tplDir, { withFileTypes: true })) {
        if (!siteEntry.isDirectory()) continue;
        const siteDir = path.join(tplDir, siteEntry.name);
        const gradleInfo = parseBuildGradle(siteDir);
        const ktFiles = walkFiles(siteDir, (p) => p.endsWith(".kt"));
        if (ktFiles.length === 0) {
          report.skipped.push({ site: `${tpl}/${siteEntry.name}`, reason: "no-kt-file" });
          continue;
        }

        for (const ktPath of ktFiles) {
          const text = fs.readFileSync(ktPath, "utf8");
          const parsed = parseMultisrcKotlinOverride(text, tpl, gradleInfo);
          if (!parsed.ok) {
            report.skipped.push({ site: `${tpl}/${siteEntry.name}`, reason: parsed.reason });
            continue;
          }
          emitSpec(`${tpl}/${siteEntry.name}`, parsed.spec);
          break;
        }
      }
    }
  }

  // 2. Modern src/<lang>/<site>/build.gradle.kts with `theme = "..."`
  if (fs.existsSync(srcRoot)) {
    for (const langEntry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
      if (!langEntry.isDirectory()) continue;
      const langDir = path.join(srcRoot, langEntry.name);
      for (const siteEntry of fs.readdirSync(langDir, { withFileTypes: true })) {
        if (!siteEntry.isDirectory()) continue;
        const siteDir = path.join(langDir, siteEntry.name);
        const gradleInfo = parseBuildGradle(siteDir);
        const rawTheme = gradleInfo.theme;
        if (!rawTheme) continue;
        const normalizedTheme = rawTheme === "madaranoajax" ? "madara" : rawTheme;
        if (!allowedTemplates.has(normalizedTheme)) continue;

        const ktFiles = walkFiles(siteDir, (p) => p.endsWith(".kt"));
        const combinedKt = ktFiles.map((p) => fs.readFileSync(p, "utf8")).join("\n");
        const unsupported = UNSUPPORTED_OVERRIDE_MARKERS.find((m) => combinedKt.includes(m));
        if (unsupported) {
          report.skipped.push({
            site: `src/${langEntry.name}/${siteEntry.name}`,
            reason: `custom-logic:${unsupported}`,
          });
          continue;
        }

        if (gradleInfo.extName && gradleInfo.baseUrl) {
          const lang = (gradleInfo.lang || langEntry.name).toLowerCase();
          const argsRaw = extractConstructorArgs(combinedKt) || "";
          const overrides = extractKotlinPropertyOverrides(
            combinedKt,
            argsRaw,
            normalizedTheme,
            gradleInfo.baseUrl,
          );
          emitSpec(`src/${langEntry.name}/${siteEntry.name}`, {
            template: normalizedTheme,
            pluginId: slugifyPluginId(lang, gradleInfo.extName),
            name: gradleInfo.extName,
            baseUrl: gradleInfo.baseUrl,
            lang,
            isNsfw: gradleInfo.isNsfw,
            version: gradleInfo.version,
            mangaUrlDirectory: overrides.mangaUrlDirectory,
            mangaSubString: overrides.mangaSubString,
            apiUrl: overrides.apiUrl,
            useAjaxChapters: rawTheme !== "madaranoajax" && !overrides.disableAjax,
          });
        } else if (ktFiles.length > 0) {
          for (const ktPath of ktFiles) {
            const parsed = parseMultisrcKotlinOverride(
              fs.readFileSync(ktPath, "utf8"),
              normalizedTheme,
              gradleInfo,
            );
            if (parsed.ok) {
              emitSpec(`src/${langEntry.name}/${siteEntry.name}`, parsed.spec);
              break;
            }
          }
        }
      }
    }
  }

  return report;
}

export function importFromManifest({
  manifestPath,
  outDir = DEFAULT_OUT_DIR,
  includeNsfw = false,
  cleanOut = false,
}) {
  const entries = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(entries)) {
    throw new Error("Manifest file must contain a JSON array of source specs");
  }
  fs.mkdirSync(outDir, { recursive: true });
  if (cleanOut) {
    for (const f of fs.readdirSync(outDir)) {
      if (f.endsWith(".msync-src.json")) {
        fs.unlinkSync(path.join(outDir, f));
      }
    }
  }

  const report = { converted: [], skipped: [] };
  for (const spec of entries) {
    if (spec.isNsfw && !includeNsfw) {
      report.skipped.push({ site: spec.name || "unknown", reason: "nsfw-filtered" });
      continue;
    }
    try {
      const bundle = buildPluginFromTemplate(spec.template, spec);
      const filename = `${bundle.manifest.pluginId}.msync-src.json`;
      validatePluginBundle(bundle, filename);
      fs.writeFileSync(
        path.join(outDir, filename),
        `${JSON.stringify(bundle, null, 2)}\n`,
        "utf8",
      );
      report.converted.push({
        pluginId: bundle.manifest.pluginId,
        name: bundle.manifest.name,
        lang: bundle.manifest.lang,
        template: spec.template,
        isNsfw: bundle.manifest.isNsfw,
        file: filename,
      });
    } catch (err) {
      report.skipped.push({ site: spec.name || "unknown", reason: err.message });
    }
  }
  return report;
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--source-dir") args.sourceDir = argv[++i];
    else if (token === "--manifest") args.manifest = argv[++i];
    else if (token === "--out-dir") args.outDir = argv[++i];
    else if (token === "--templates") args.templates = argv[++i].split(",").filter(Boolean);
    else if (token === "--langs") args.langs = argv[++i].split(",").filter(Boolean);
    else if (token === "--include-nsfw") args.includeNsfw = true;
    else if (token === "--clean") args.cleanOut = true;
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.sourceDir && !opts.manifest) {
    console.error(
      "Usage:\n" +
        "  node scripts/import-keiyoushi.mjs --source-dir <extensions-source-path> [--templates mangathemesia,madara,heancms,iken,mangabox] [--langs id,en,all] [--include-nsfw] [--clean] [--out-dir plugins]\n" +
        "  node scripts/import-keiyoushi.mjs --manifest <sources.json> [--include-nsfw] [--clean] [--out-dir plugins]",
    );
    process.exit(2);
  }

  const report = opts.manifest
    ? importFromManifest({
        manifestPath: path.resolve(opts.manifest),
        outDir: opts.outDir ? path.resolve(opts.outDir) : DEFAULT_OUT_DIR,
        includeNsfw: Boolean(opts.includeNsfw),
        cleanOut: Boolean(opts.cleanOut),
      })
    : importFromKeiyoushiSourceDir({
        sourceDir: path.resolve(opts.sourceDir),
        outDir: opts.outDir ? path.resolve(opts.outDir) : DEFAULT_OUT_DIR,
        templates: opts.templates || SUPPORTED_TEMPLATES,
        langs: opts.langs || null,
        includeNsfw: Boolean(opts.includeNsfw),
        cleanOut: Boolean(opts.cleanOut),
      });

  console.log(
    `Converted ${report.converted.length} non-APK plugin(s), skipped ${report.skipped.length}.`,
  );
  if (report.converted.length > 0) {
    console.log("Sample converted:", report.converted.slice(0, 10).map((c) => c.file).join(", "));
  }
}
