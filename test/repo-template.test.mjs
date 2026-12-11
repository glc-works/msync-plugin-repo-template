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

test("SSRF host checks allow public fc/fd domains and block RFC1918, CGNAT, and IPv4-mapped IPv6", () => {
  // Valid public domains starting with fc/fd must NOT be blocked
  const ok = validatePluginBundle(
    {
      kind: "declarative_json",
      manifest: {
        pluginId: "public-fc-domain",
        name: "FC2 Reader",
        lang: "ja",
        version: "1.0.0",
        allowedHosts: ["fc2.com", "fdroid.org"],
      },
      searchUrlTemplate: "https://fc2.com/search?q={query}&p={page}",
      chaptersUrlTemplate: "https://fc2.com/m/{mangaId}",
      pagesUrlTemplate: "https://fdroid.org/c/{chapterId}",
    },
    "fc2.msync-src.json",
  );
  assert.equal(ok.pluginId, "public-fc-domain");

  for (const blockedHost of ["172.16.0.1", "100.64.0.1", "[::ffff:127.0.0.1]", "[fc00::1]"]) {
    assert.throws(
      () =>
        validatePluginBundle(
          {
            kind: "declarative_json",
            manifest: {
              pluginId: "bad-ip",
              name: "Bad IP",
              lang: "en",
              version: "1.0.0",
              allowedHosts: [blockedHost],
            },
            searchUrlTemplate: `https://${blockedHost}/search?q={query}`,
            chaptersUrlTemplate: `https://${blockedHost}/m/{mangaId}`,
            pagesUrlTemplate: `https://${blockedHost}/c/{chapterId}`,
          },
          "bad-ip.msync-src.json",
        ),
      /private|disallowed/i,
    );
  }

  // Minimal valid WASM binary (\0asm v1) missing required exports must be rejected
  assert.throws(
    () =>
      validatePluginBundle(
        {
          kind: "wasm_sandbox",
          manifest: {
            pluginId: "empty-wasm",
            name: "Empty WASM",
            lang: "en",
            version: "1.0.0",
            allowedHosts: ["api.example.org"],
          },
          wasmBase64: Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).toString("base64"),
        },
        "empty-wasm.msync-src.json",
      ),
    /missing required export/i,
  );

  // Strict hex validation rejects trailing garbage after 64 valid hex chars
  assert.throws(() => seedHexToKeyPair("a".repeat(64) + "zzzz"), /64 hex characters/i);
});

test("import-keiyoushi handles nested constructor parentheses and modern src/ .kt overrides", async () => {
  const { parseMultisrcKotlinOverride, importFromKeiyoushiSourceDir } = await import(
    "../scripts/import-keiyoushi.mjs"
  );

  // Nested parentheses (SimpleDateFormat) must not truncate constructor parsing or pollute stringLiterals
  const nestedKt = `
    package eu.kanade.tachiyomi.extension.id.komikdemo
    class KomikDemo : MangaThemesia(
      "Komik Demo",
      "https://komikdemo.example",
      "id",
      "/komik",
      SimpleDateFormat("MMM dd, yyyy", Locale("id")),
    ) {
      override val hasProjectPage = true
    }
  `;
  const parsed = parseMultisrcKotlinOverride(nestedKt, "mangathemesia", { version: "1.0.4" });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec.name, "Komik Demo");
  assert.equal(parsed.spec.baseUrl, "https://komikdemo.example");
  assert.equal(parsed.spec.lang, "id");
  assert.equal(parsed.spec.mangaUrlDirectory, "/komik");

  // Modern src/<lang>/<site>/ layout must still respect .kt property overrides
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "msync-keiyoushi-"));
  try {
    const siteDir = path.join(tmpDir, "src", "en", "custommadara");
    fs.mkdirSync(siteDir, { recursive: true });
    fs.writeFileSync(
      path.join(siteDir, "build.gradle.kts"),
      `extName = "Custom Madara"\nbaseUrl = "https://custommadara.example"\nlang = "en"\ntheme = "madara"\nextVersionCode = 7\n`,
    );
    fs.writeFileSync(
      path.join(siteDir, "CustomMadara.kt"),
      `class CustomMadara : Madara("Custom Madara", "https://custommadara.example", "en") {\n  override val mangaSubString = "series"\n  override val useNewChapterEndpoint = false\n}\n`,
    );
    const outDir = path.join(tmpDir, "out");
    const report = importFromKeiyoushiSourceDir({ sourceDir: tmpDir, outDir });
    assert.equal(report.converted.length, 1);
    const bundle = JSON.parse(
      fs.readFileSync(path.join(outDir, report.converted[0].file), "utf8"),
    );
    assert.equal(bundle.chaptersMethod, undefined);
    assert.ok(bundle.popularUrlTemplate.includes("/series/"));
    assert.ok(bundle.latestUrlTemplate.includes("https://custommadara.example/series/"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

