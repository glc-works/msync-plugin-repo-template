#!/usr/bin/env node
/**
 * Verifies a built `dist/` repository:
 * 1. Verifies Ed25519 signature over exact `payloadJson` bytes in `dist/index.json`.
 * 2. Optionally enforces `--expected-key <64-hex>` pinning.
 * 3. Re-hashes every `dist/plugins/<file>` file and confirms exact SHA-256 match with `index.json`.
 * 4. Re-validates every plugin bundle's manifest & HTTPS/SSRF constraints.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pubKeyHexToPublicKey } from "./keygen.mjs";
import { assertHttpsPublicUrl, validatePluginBundle } from "./build-repo.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = path.resolve(__dirname, "../dist");

export function verifyBuiltRepo({ distDir = DEFAULT_DIST, expectedKeyHex = null } = {}) {
  const indexPath = path.join(distDir, "index.json");
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Missing ${indexPath}`);
  }
  const signed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  if (typeof signed.payloadJson !== "string" || typeof signed.signatureHex !== "string") {
    throw new Error("index.json must contain payloadJson and signatureHex strings");
  }

  const index = JSON.parse(signed.payloadJson);
  if (index.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion ${index.schemaVersion}`);
  }
  if (expectedKeyHex && index.signingKeyHex.toLowerCase() !== expectedKeyHex.trim().toLowerCase()) {
    throw new Error("Repository signingKeyHex does not match expected pinned key");
  }

  const pubKey = pubKeyHexToPublicKey(index.signingKeyHex);
  const sigHex = String(signed.signatureHex || "").trim();
  if (!/^[0-9a-f]{128}$/i.test(sigHex)) {
    throw new Error("signatureHex must be 64 bytes (128 hex characters)");
  }
  const sig = Buffer.from(sigHex, "hex");
  const validSig = crypto.verify(null, Buffer.from(signed.payloadJson, "utf8"), pubKey, sig);
  if (!validSig) {
    throw new Error("Ed25519 signature verification failed on dist/index.json");
  }

  for (const entry of index.plugins) {
    assertHttpsPublicUrl(entry.pluginUrl, `index pluginUrl for ${entry.manifest?.pluginId || "unknown"}`);
    const u = new URL(entry.pluginUrl);
    const filename = decodeURIComponent(path.posix.basename(u.pathname));
    const localBundlePath = path.join(distDir, "plugins", filename);
    if (!fs.existsSync(localBundlePath)) {
      throw new Error(`Missing built plugin bundle: ${localBundlePath}`);
    }
    const rawBytes = fs.readFileSync(localBundlePath);
    const actualSha = crypto.createHash("sha256").update(rawBytes).digest("hex");
    if (actualSha !== String(entry.sha256Hex || "").toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for ${filename} (expected ${entry.sha256Hex}, got ${actualSha})`,
      );
    }
    const parsedBundle = JSON.parse(rawBytes.toString("utf8"));
    const validatedManifest = validatePluginBundle(parsedBundle, filename);
    if (entry.kind !== parsedBundle.kind) {
      throw new Error(`Kind mismatch for ${filename} (index=${entry.kind}, bundle=${parsedBundle.kind})`);
    }
    if (entry.manifest?.pluginId !== validatedManifest.pluginId) {
      throw new Error(
        `pluginId mismatch for ${filename} (index=${entry.manifest?.pluginId}, bundle=${validatedManifest.pluginId})`,
      );
    }
  }

  return {
    ok: true,
    repoId: index.repoId,
    signingKeyHex: index.signingKeyHex,
    verifiedPlugins: index.plugins.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const keyIdx = process.argv.indexOf("--expected-key");
  const expectedKeyHex = keyIdx !== -1 ? process.argv[keyIdx + 1] : null;
  const res = verifyBuiltRepo({ expectedKeyHex });
  console.log(JSON.stringify(res, null, 2));
}
