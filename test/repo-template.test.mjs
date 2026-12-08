import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateEd25519RepoKeyPair, seedHexToKeyPair } from "../scripts/keygen.mjs";
import { buildRepo, validatePluginBundle } from "../scripts/build-repo.mjs";
import { verifyBuiltRepo } from "../scripts/verify-repo.mjs";

test("Ed25519 keygen produces deterministic public key from 32-byte seed", () => {
  const pair = generateEd25519RepoKeyPair();
  assert.equal(pair.privateSeedHex.length, 64);
  assert.equal(pair.signingKeyHex.length, 64);
  const restored = seedHexToKeyPair(pair.privateSeedHex);
  assert.equal(restored.signingKeyHex, pair.signingKeyHex);
});

test("buildRepo + verifyBuiltRepo sign index.json, verify SHA-256 bundles, and reject tampering", () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "msync-repo-template-"));
  try {
    const pair = generateEd25519RepoKeyPair();
    const built = buildRepo({
      outDir: tmpOut,
      seedHex: pair.privateSeedHex,
      nowMs: 1733350000000,
    });
    assert.equal(built.pluginCount, 3);
    assert.equal(built.signingKeyHex, pair.signingKeyHex);
    assert.ok(fs.existsSync(path.join(tmpOut, "index.json")));
    assert.ok(fs.existsSync(path.join(tmpOut, "index.html")));
    assert.ok(fs.existsSync(path.join(tmpOut, ".nojekyll")));

    // 1. Valid verification with pinned key
    const verified = verifyBuiltRepo({ distDir: tmpOut, expectedKeyHex: pair.signingKeyHex });
    assert.equal(verified.ok, true);
    assert.equal(verified.verifiedPlugins, 3);

    // 2. Wrong pinned key fails
    assert.throws(
      () => verifyBuiltRepo({ distDir: tmpOut, expectedKeyHex: "0".repeat(64) }),
      /expected pinned key/i,
    );

    // 3. Tampering with a plugin file breaks SHA-256 verification
    const bundlePath = path.join(tmpOut, "plugins", "example-html-selectors.msync-src.json");
    const originalBundle = fs.readFileSync(bundlePath, "utf8");
    fs.writeFileSync(bundlePath, originalBundle + " ");
    assert.throws(() => verifyBuiltRepo({ distDir: tmpOut }), /SHA-256 mismatch/i);
    fs.writeFileSync(bundlePath, originalBundle);

    // 4. Tampering with index.json payload breaks Ed25519 signature
    const indexPath = path.join(tmpOut, "index.json");
    const signed = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    signed.payloadJson = signed.payloadJson.replace("Template", "Tampered");
    fs.writeFileSync(indexPath, JSON.stringify(signed));
    assert.throws(() => verifyBuiltRepo({ distDir: tmpOut }), /Ed25519 signature verification failed/i);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test("validatePluginBundle rejects insecure HTTP URLs, private SSRF hosts, and non-WASM payloads", () => {
  assert.throws(
    () =>
      validatePluginBundle(
        {
          kind: "declarative_json",
          manifest: {
            pluginId: "bad-http",
            name: "Bad HTTP",
            lang: "en",
            version: "1.0.0",
            allowedHosts: ["api.example.org"],
          },
          searchUrlTemplate: "http://api.example.org/search?q={query}",
          chaptersUrlTemplate: "https://api.example.org/m/{mangaId}",
          pagesUrlTemplate: "https://api.example.org/c/{chapterId}",
        },
        "bad.msync-src.json",
      ),
    /must use https/i,
  );

  assert.throws(
    () =>
      validatePluginBundle(
        {
          kind: "declarative_json",
          manifest: {
            pluginId: "bad-ssrf",
            name: "Bad SSRF",
            lang: "en",
            version: "1.0.0",
            allowedHosts: ["127.0.0.1"],
          },
          searchUrlTemplate: "https://127.0.0.1/search?q={query}",
          chaptersUrlTemplate: "https://127.0.0.1/m/{mangaId}",
          pagesUrlTemplate: "https://127.0.0.1/c/{chapterId}",
        },
        "ssrf.msync-src.json",
      ),
    /private|disallowed/i,
  );

  assert.throws(
    () =>
      validatePluginBundle(
        {
          kind: "wasm_sandbox",
          manifest: {
            pluginId: "bad-wasm",
            name: "Bad WASM",
            lang: "en",
            version: "1.0.0",
            allowedHosts: ["api.example.org"],
          },
          wasmBase64: Buffer.from("not-a-wasm-binary").toString("base64"),
        },
        "bad-wasm.msync-src.json",
      ),
    /magic header/i,
  );
});
