#!/usr/bin/env node
/**
 * Builds a static, Ed25519-signed MSync BYOR plugin repository into `dist/`:
 * - `dist/index.json` (`SignedPluginRepoIndex`: `{ payloadJson, signatureHex }`)
 * - `dist/plugins/<file>.msync-src.json` (exact byte-preserved copies matching SHA-256)
 * - `dist/index.html` (human-friendly landing page showing repo URL, pinned key, and plugin list)
 *
 * Usage:
 *   MSYNC_REPO_SEED_HEX=<64-hex> node scripts/build-repo.mjs
 *   node scripts/build-repo.mjs --ephemeral   # PR / local dry-run with throwaway Ed25519 key
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateEd25519RepoKeyPair, seedHexToKeyPair } from "./keygen.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, "..");

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 255 && parts[1] === 255 && parts[2] === 255 && parts[3] === 255)
  );
}

export function isPrivateOrReservedHost(rawHost) {
  let host = String(rawHost || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    return isPrivateIpv4(host);
  }
  if (ipVer === 6) {
    if (host === "::" || host === "::1") return true;
    const mappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    const firstHextet = host.split(":")[0];
    if (/^fe[89ab][0-9a-f]?$/i.test(firstHextet) || /^f[cd][0-9a-f]{2}$/i.test(firstHextet)) {
      return true;
    }
  }
  return false;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function assertHttpsPublicUrl(rawUrl, label, allowedHosts = null) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`Invalid ${label}: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label} must use https:// (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed credentials`);
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || isPrivateOrReservedHost(host)) {
    throw new Error(`${label} cannot target private/loopback host '${host}'`);
  }
  if (Array.isArray(allowedHosts)) {
    const ok = allowedHosts.some((p) => {
      const clean = String(p || "").trim().toLowerCase().replace(/\.$/, "");
      return clean && (host === clean || host.endsWith(`.${clean}`));
    });
    if (!ok) {
      throw new Error(`${label} host '${host}' is not in manifest.allowedHosts`);
    }
  }
  return host;
}

export function validatePluginBundle(bundle, filename) {
  if (!bundle || typeof bundle !== "object") {
    throw new Error(`${filename}: bundle must be a JSON object`);
  }
  const kind = bundle.kind;
  if (kind !== "declarative_json" && kind !== "declarative_html" && kind !== "wasm_sandbox") {
    throw new Error(
      `${filename}: unsupported kind '${kind}' (expected declarative_json, declarative_html, or wasm_sandbox)`,
    );
  }
  const m = bundle.manifest;
  if (!m || typeof m !== "object") {
    throw new Error(`${filename}: missing manifest`);
  }
  if (typeof m.pluginId !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(m.pluginId)) {
    throw new Error(`${filename}: invalid manifest.pluginId '${m.pluginId}'`);
  }
  if (typeof m.name !== "string" || !m.name.trim()) {
    throw new Error(`${filename}: manifest.name must be non-empty`);
  }
  if (typeof m.lang !== "string" || !m.lang.trim()) {
    throw new Error(`${filename}: manifest.lang must be non-empty`);
  }
  if (typeof m.version !== "string" || !m.version.trim()) {
    throw new Error(`${filename}: manifest.version must be non-empty`);
  }
  const abi = m.abiVersion ?? 1;
  if (abi !== 1) {
    throw new Error(`${filename}: unsupported manifest.abiVersion ${abi} (expected 1)`);
  }
  if (!Array.isArray(m.allowedHosts) || m.allowedHosts.length === 0) {
    throw new Error(`${filename}: manifest.allowedHosts must be a non-empty array`);
  }
  for (const h of m.allowedHosts) {
    const clean = String(h || "").trim().toLowerCase();
    if (!clean || isPrivateOrReservedHost(clean)) {
      throw new Error(`${filename}: disallowed private/empty host '${h}' in allowedHosts`);
    }
  }

  if (bundle.headers !== undefined) {
    if (!bundle.headers || typeof bundle.headers !== "object" || Array.isArray(bundle.headers)) {
      throw new Error(`${filename}: headers must be a key-value object`);
    }
    for (const [k, v] of Object.entries(bundle.headers)) {
      if (!k.trim() || /[\x00-\x1f\x7f:]/.test(k) || /[\r\n\x00]/.test(String(v ?? ""))) {
        throw new Error(`${filename}: invalid header '${k}'`);
      }
    }
  }

  const checkTemplate = (tpl, label, baseForMangaUrl = null) => {
    const substituted = String(tpl || "")
      .replaceAll("{query}", "test")
      .replaceAll("{page}", "1")
      .replaceAll("{sort}", "popular")
      .replaceAll("{status}", "ongoing")
      .replaceAll("{genre}", "action")
      .replaceAll("{mangaId}", "test")
      .replaceAll("{mangaUrl}", baseForMangaUrl ? `${baseForMangaUrl.replace(/\/+$/, "")}/manga/test` : "https://example.invalid/manga/test")
      .replaceAll("{chapterId}", "test");
    assertHttpsPublicUrl(substituted, `${filename} ${label}`, m.allowedHosts);
  };

  if (kind === "declarative_json") {
    if (bundle.baseUrl) assertHttpsPublicUrl(bundle.baseUrl, `${filename} baseUrl`, m.allowedHosts);
    checkTemplate(bundle.searchUrlTemplate, "searchUrlTemplate");
    if (bundle.popularUrlTemplate) checkTemplate(bundle.popularUrlTemplate, "popularUrlTemplate");
    if (bundle.latestUrlTemplate) checkTemplate(bundle.latestUrlTemplate, "latestUrlTemplate");
    checkTemplate(bundle.chaptersUrlTemplate, "chaptersUrlTemplate");
    checkTemplate(bundle.pagesUrlTemplate, "pagesUrlTemplate");
    if (
      bundle.responseFormat &&
      !["msync", "heancms", "iken"].includes(String(bundle.responseFormat).toLowerCase())
    ) {
      throw new Error(`${filename}: unsupported responseFormat '${bundle.responseFormat}'`);
    }
  } else if (kind === "declarative_html") {
    assertHttpsPublicUrl(bundle.baseUrl, `${filename} baseUrl`, m.allowedHosts);
    checkTemplate(bundle.searchUrlTemplate, "searchUrlTemplate");
    if (bundle.popularUrlTemplate) checkTemplate(bundle.popularUrlTemplate, "popularUrlTemplate");
    if (bundle.latestUrlTemplate) checkTemplate(bundle.latestUrlTemplate, "latestUrlTemplate");
    if (bundle.chaptersUrlTemplate) {
      checkTemplate(bundle.chaptersUrlTemplate, "chaptersUrlTemplate", bundle.baseUrl);
    }
    if (
      bundle.chaptersMethod &&
      !["GET", "POST"].includes(String(bundle.chaptersMethod).toUpperCase())
    ) {
      throw new Error(`${filename}: unsupported chaptersMethod '${bundle.chaptersMethod}'`);
    }
    if (bundle.pagesUrlTemplate) checkTemplate(bundle.pagesUrlTemplate, "pagesUrlTemplate");
    if (!bundle.search?.item || !bundle.search?.title || !bundle.search?.url) {
      throw new Error(`${filename}: search selectors (item, title, url) are required`);
    }
    if (!bundle.chapters?.item || !bundle.chapters?.name || !bundle.chapters?.url) {
      throw new Error(`${filename}: chapters selectors (item, name, url) are required`);
    }
    if (!bundle.pages?.image) {
      throw new Error(`${filename}: pages.image selector is required`);
    }
    if (
      bundle.pages.scriptJsonExtractor &&
      String(bundle.pages.scriptJsonExtractor).toLowerCase() !== "ts_reader"
    ) {
      throw new Error(
        `${filename}: unsupported pages.scriptJsonExtractor '${bundle.pages.scriptJsonExtractor}'`,
      );
    }
  } else if (kind === "wasm_sandbox") {
    if (typeof bundle.wasmBase64 !== "string" || !bundle.wasmBase64.trim()) {
      throw new Error(`${filename}: wasmBase64 must be a non-empty base64 string`);
    }
    const rawWasm = Buffer.from(bundle.wasmBase64.trim(), "base64");
    if (rawWasm.length < 8 || rawWasm.length > 2 * 1024 * 1024) {
      throw new Error(`${filename}: decoded WASM module size out of bounds (8..2097152 bytes)`);
    }
    if (rawWasm[0] !== 0x00 || rawWasm[1] !== 0x61 || rawWasm[2] !== 0x73 || rawWasm[3] !== 0x6d) {
      throw new Error(`${filename}: decoded wasmBase64 does not start with \\0asm magic header`);
    }
    let wasmMod;
    try {
      wasmMod = new WebAssembly.Module(rawWasm);
    } catch (err) {
      throw new Error(`${filename}: invalid WASM module bytecode (${err.message})`);
    }
    const imports = WebAssembly.Module.imports(wasmMod);
    if (imports.length > 0) {
      throw new Error(
        `${filename}: Tier-3 WASM plugin must have zero host imports (found ${imports[0].module}.${imports[0].name})`,
      );
    }
    const exportsSet = new Set(WebAssembly.Module.exports(wasmMod).map((e) => e.name));
    for (const reqExp of ["memory", "msync_alloc", "msync_build_request", "msync_parse_response"]) {
      if (!exportsSet.has(reqExp)) {
        throw new Error(`${filename}: WASM module missing required export '${reqExp}'`);
      }
    }
  }

  return {
    pluginId: m.pluginId,
    name: m.name.trim(),
    lang: m.lang.trim(),
    version: m.version.trim(),
    abiVersion: 1,
    isNsfw: Boolean(m.isNsfw),
    allowedHosts: m.allowedHosts.map((h) => String(h).trim().toLowerCase()),
    maxRequestsPerMinute: Number(m.maxRequestsPerMinute) || 30,
  };
}

function renderLandingHtml({ index, indexUrl }) {
  const rows = index.plugins
    .map(
      (p) => `<tr>
        <td><strong>${escapeHtml(p.manifest.name)}</strong><br/><code>${escapeHtml(p.manifest.pluginId)}</code></td>
        <td><code>${escapeHtml(p.manifest.lang.toUpperCase())}</code></td>
        <td>${p.kind === "wasm_sandbox" ? "WASM Sandbox (Tier 3)" : p.kind === "declarative_html" ? "HTML Selectors" : "JSON API"}</td>
        <td><code>v${escapeHtml(p.manifest.version)}</code></td>
        <td>${p.manifest.isNsfw ? '<span class="badge warn">NSFW</span>' : '<span class="badge ok">SFW</span>'}</td>
        <td><code>${escapeHtml(p.sha256Hex.slice(0, 16))}…</code></td>
      </tr>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(index.name)} — MSync Plugin Repo</title>
  <style>
    :root { color-scheme: dark; --bg:#0d1117; --card:#161b22; --border:#30363d; --ink:#e6edf3; --muted:#8b949e; --accent:#58a6ff; --ok:#3fb950; --warn:#f85149; }
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--ink); line-height:1.5; }
    main { max-width:920px; margin:0 auto; padding:32px 20px 60px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px 20px; margin-bottom:20px; }
    h1 { margin:0 0 6px; font-size:26px; }
    code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; background:rgba(110,118,129,.18); padding:2px 6px; border-radius:6px; word-break:break-all; }
    table { width:100%; border-collapse:collapse; font-size:13.5px; }
    th, td { text-align:left; padding:10px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
    th { color:var(--muted); font-weight:600; }
    .badge { display:inline-block; padding:2px 8px; border-radius:99px; font-size:11.5px; font-weight:600; }
    .badge.ok { background:rgba(63,185,80,.15); color:var(--ok); }
    .badge.warn { background:rgba(248,81,73,.15); color:var(--warn); }
    .muted { color:var(--muted); font-size:13.5px; }
  </style>
</head>
<body>
  <main>
    <div class="card">
      <h1>${escapeHtml(index.name)}</h1>
      <p class="muted">Portable non-APK MSync source plugin repository (Ed25519 signed + SHA-256 verified). No APK installation required.</p>
      <p><strong>Repo Index URL:</strong><br/><code>${escapeHtml(indexUrl)}</code></p>
      <p><strong>Pinned Ed25519 Public Key:</strong><br/><code>${escapeHtml(index.signingKeyHex)}</code></p>
      <p class="muted">Paste the Repo Index URL (and optionally the Pinned Public Key) into <strong>MSync → Sources → Portable Non-APK Plugin Repos (BYOR)</strong>.</p>
    </div>
    <div class="card">
      <h2 style="margin-top:0; font-size:18px;">Published Plugins (${index.plugins.length})</h2>
      <table>
        <thead><tr><th>Plugin</th><th>Lang</th><th>Engine</th><th>Version</th><th>Rating</th><th>SHA-256</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </main>
</body>
</html>
`;
}

export function buildRepo({
  rootDir = DEFAULT_ROOT,
  outDir = path.join(rootDir, "dist"),
  seedHex = process.env.MSYNC_REPO_SEED_HEX || "",
  ephemeral = false,
  nowMs = Date.now(),
} = {}) {
  const configPath = path.join(rootDir, "repo.config.json");
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  if (!config.repoId?.trim() || !config.name?.trim()) {
    throw new Error("repo.config.json requires non-empty repoId and name");
  }
  const baseUrl = String(config.baseUrl || "").trim().replace(/\/+$/, "");
  assertHttpsPublicUrl(baseUrl, "repo.config.json baseUrl");
  if (config.website && String(config.website).trim()) {
    assertHttpsPublicUrl(String(config.website).trim(), "repo.config.json website");
  }

  let keyPair;
  if (seedHex && seedHex.trim()) {
    keyPair = seedHexToKeyPair(seedHex.trim());
    if (
      config.signingKeyHex &&
      config.signingKeyHex.trim() &&
      config.signingKeyHex.trim().toLowerCase() !== keyPair.signingKeyHex.toLowerCase()
    ) {
      throw new Error(
        `MSYNC_REPO_SEED_HEX public key (${keyPair.signingKeyHex}) does not match repo.config.json signingKeyHex (${config.signingKeyHex})`,
      );
    }
  } else if (ephemeral) {
    keyPair = generateEd25519RepoKeyPair();
  } else {
    throw new Error(
      "MSYNC_REPO_SEED_HEX is required to sign dist/index.json (or pass --ephemeral for PR/local dry-run)",
    );
  }

  const pluginsDir = path.join(rootDir, "plugins");
  const files = fs
    .readdirSync(pluginsDir)
    .filter((f) => f.endsWith(".msync-src.json"))
    .sort();
  if (files.length === 0) {
    throw new Error("No *.msync-src.json bundles found in plugins/");
  }

  const outPluginsDir = path.join(outDir, "plugins");
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outPluginsDir, { recursive: true });

  const seenIds = new Set();
  const entries = [];

  for (const file of files) {
    const srcPath = path.join(pluginsDir, file);
    const rawBytes = fs.readFileSync(srcPath);
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    const manifest = validatePluginBundle(parsed, file);

    if (seenIds.has(manifest.pluginId)) {
      throw new Error(`Duplicate pluginId '${manifest.pluginId}' in ${file}`);
    }
    seenIds.add(manifest.pluginId);

    const sha256Hex = crypto.createHash("sha256").update(rawBytes).digest("hex");
    fs.writeFileSync(path.join(outPluginsDir, file), rawBytes);

    entries.push({
      manifest,
      kind: parsed.kind,
      pluginUrl: `${baseUrl}/plugins/${encodeURIComponent(file)}`,
      sha256Hex,
    });
  }

  const index = {
    schemaVersion: 1,
    repoId: config.repoId.trim(),
    name: config.name.trim(),
    ...(config.website ? { website: String(config.website).trim() } : {}),
    signingKeyHex: keyPair.signingKeyHex,
    updatedAtMs: Math.trunc(nowMs),
    plugins: entries,
  };

  const payloadJson = JSON.stringify(index);
  const signatureHex = crypto
    .sign(null, Buffer.from(payloadJson, "utf8"), keyPair.privateKey)
    .toString("hex");
  const signedIndex = { payloadJson, signatureHex };

  fs.writeFileSync(path.join(outDir, "index.json"), JSON.stringify(signedIndex, null, 2) + "\n");
  fs.writeFileSync(
    path.join(outDir, "index.html"),
    renderLandingHtml({ index, indexUrl: `${baseUrl}/index.json` }),
  );
  // Ensure GitHub Pages serves dotfiles / raw JSON cleanly without Jekyll interference
  fs.writeFileSync(path.join(outDir, ".nojekyll"), "");

  return {
    outDir,
    signingKeyHex: keyPair.signingKeyHex,
    ephemeral: Boolean(!seedHex.trim() && ephemeral),
    pluginCount: entries.length,
    index,
    signedIndex,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ephemeral = process.argv.includes("--ephemeral");
  const res = buildRepo({ ephemeral });
  console.log(
    JSON.stringify(
      {
        ok: true,
        outDir: res.outDir,
        repoId: res.index.repoId,
        signingKeyHex: res.signingKeyHex,
        ephemeralKey: res.ephemeral,
        pluginCount: res.pluginCount,
      },
      null,
      2,
    ),
  );
}
