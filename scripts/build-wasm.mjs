#!/usr/bin/env node
/**
 * Compiles a zero-import Rust Tier-3 WASM plugin crate (`wasm32-unknown-unknown`)
 * and packages it into a schema-valid `.msync-src.json` bundle.
 *
 * Usage:
 *   npm run build:wasm -- \
 *     --crate wasm-sdk/ssr-reader \
 *     --id example-wasm-ssr-reader \
 *     --name "Example WASM SSR Reader" \
 *     --lang en \
 *     --hosts reader.example.org,cdn.example.org \
 *     --out plugins/example-wasm-ssr-reader.msync-src.json
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePluginBundle } from "./build-repo.mjs";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith("--")) {
      const key = k.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

export async function packageWasmPlugin({
  crateDir,
  pluginId,
  name,
  lang = "en",
  version = "1.0.0",
  allowedHosts,
  isNsfw = false,
  supportsLatest = true,
  maxRequestsPerMinute = 30,
  maxFuel = 5000000,
  maxMemoryPages = 64,
  outFile,
}) {
  const absCrate = path.resolve(crateDir);
  const cargoToml = fs.readFileSync(path.join(absCrate, "Cargo.toml"), "utf8");
  const pkgMatch = cargoToml.match(/^\s*name\s*=\s*"([^"]+)"/m);
  if (!pkgMatch) {
    throw new Error(`Could not determine package name in ${absCrate}/Cargo.toml`);
  }
  const crateName = pkgMatch[1].replace(/-/g, "_");

  execFileSync(
    "cargo",
    ["build", "--target", "wasm32-unknown-unknown", "--release"],
    { cwd: absCrate, stdio: "inherit" },
  );

  const wasmPath = path.join(
    absCrate,
    "target",
    "wasm32-unknown-unknown",
    "release",
    `${crateName}.wasm`,
  );
  const wasmBytes = fs.readFileSync(wasmPath);

  const bundle = {
    $schema: "../schemas/msync-src.schema.json",
    kind: "wasm_sandbox",
    manifest: {
      pluginId,
      name,
      lang,
      version,
      abiVersion: 1,
      isNsfw: Boolean(isNsfw),
      allowedHosts,
      maxRequestsPerMinute: Number(maxRequestsPerMinute),
    },
    wasmBase64: wasmBytes.toString("base64"),
    maxFuel: Number(maxFuel),
    maxMemoryPages: Number(maxMemoryPages),
    supportsLatest: Boolean(supportsLatest),
  };

  validatePluginBundle(bundle, outFile || `${pluginId}.msync-src.json`);

  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(path.resolve(outFile), `${JSON.stringify(bundle, null, 2)}\n`);
  }
  return { bundle, wasmSizeBytes: wasmBytes.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv);
  const crateDir = args.crate || "wasm-sdk/ssr-reader";
  const pluginId = args.id || "example-wasm-ssr-reader";
  const name = args.name || "Example WASM SSR Reader (Template)";
  const lang = args.lang || "en";
  const hosts = String(args.hosts || "reader.example.org,cdn.example.org")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  const outFile = args.out || `plugins/${pluginId}.msync-src.json`;

  const { wasmSizeBytes } = await packageWasmPlugin({
    crateDir,
    pluginId,
    name,
    lang,
    version: args.version || "1.0.0",
    allowedHosts: hosts,
    isNsfw: args.nsfw === "true" || args.nsfw === true,
    supportsLatest: args["supports-latest"] !== "false",
    maxFuel: args["max-fuel"] ? Number(args["max-fuel"]) : 5000000,
    maxMemoryPages: args["max-memory-pages"] ? Number(args["max-memory-pages"]) : 64,
    maxRequestsPerMinute: args["max-rpm"] ? Number(args["max-rpm"]) : 30,
    outFile,
  });
  console.log(`Built & verified zero-import WASM plugin (${wasmSizeBytes} bytes) -> ${outFile}`);
}
