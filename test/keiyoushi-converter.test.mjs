import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRepo, validatePluginBundle } from "../scripts/build-repo.mjs";
import { verifyBuiltRepo } from "../scripts/verify-repo.mjs";
import { generateEd25519RepoKeyPair } from "../scripts/keygen.mjs";
import {
  buildPluginFromTemplate,
  SUPPORTED_TEMPLATES,
} from "../scripts/templates.mjs";
import {
  importFromKeiyoushiSourceDir,
  importFromManifest,
  parseMultisrcKotlinOverride,
} from "../scripts/import-keiyoushi.mjs";

test("all 4 multisrc templates produce valid MSync bundles passing strict validation", () => {
  const samples = [
    ["mangathemesia", { name: "Demo Themesia", baseUrl: "https://themesia.example", lang: "id" }],
    ["madara", { name: "Demo Madara", baseUrl: "https://madara.example", lang: "en" }],
    [
      "heancms",
      {
        name: "Demo Hean",
        baseUrl: "https://hean.example",
        apiUrl: "https://api.hean.example",
        lang: "en",
      },
    ],
    ["mangabox", { name: "Demo Box", baseUrl: "https://box.example", lang: "en" }],
  ];
  assert.ok(SUPPORTED_TEMPLATES.includes("iken"));

  for (const [tpl, opts] of samples) {
    const bundle = buildPluginFromTemplate(tpl, opts);
    const manifest = validatePluginBundle(bundle, `${tpl}.msync-src.json`);
    assert.equal(manifest.name, opts.name);
    if (tpl === "mangathemesia") {
      assert.equal(bundle.pages.scriptJsonExtractor, "ts_reader");
    }
    if (tpl === "madara") {
      assert.equal(bundle.chaptersMethod, "POST");
      assert.equal(bundle.chaptersSuffix, "ajax/chapters/");
    }
    if (tpl === "heancms") {
      assert.equal(bundle.kind, "declarative_json");
      assert.equal(bundle.responseFormat, "heancms");
    }
  }
});

test("parseMultisrcKotlinOverride extracts standard configs and rejects custom JS/Bitmap decryptors", () => {
  const themesiaKt = `
    package eu.kanade.tachiyomi.extension.id.demokomik
    class DemoKomik : MangaThemesia("Demo Komik", "https://demokomik.example", "id", "/komik")
  `;
  const ok = parseMultisrcKotlinOverride(themesiaKt, "mangathemesia", {
    extName: "Demo Komik",
    version: "1.0.5",
    isNsfw: false,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.spec.name, "Demo Komik");
  assert.equal(ok.spec.baseUrl, "https://demokomik.example");
  assert.equal(ok.spec.lang, "id");
  assert.equal(ok.spec.mangaUrlDirectory, "/komik");

  const customKt = `
    class ScrambledSite : Madara("Scrambled", "https://scrambled.example", "en") {
        override fun pageListParse(document: Document): List<Page> = emptyList()
    }
  `;
  const rejected = parseMultisrcKotlinOverride(customKt, "madara", {});
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /custom-logic/);
});

test("importFromKeiyoushiSourceDir converts multisrc fixtures, enforces NSFW filter, and signs/verifies cleanly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msync-import-test-"));
  try {
    // Fake multisrc/overrides tree
    const sfwDir = path.join(tmp, "src-repo", "multisrc", "overrides", "mangathemesia", "demoid");
    const nsfwDir = path.join(tmp, "src-repo", "multisrc", "overrides", "madara", "adulten");
    const heanDir = path.join(tmp, "src-repo", "multisrc", "overrides", "heancms", "heanen");
    fs.mkdirSync(sfwDir, { recursive: true });
    fs.mkdirSync(nsfwDir, { recursive: true });
    fs.mkdirSync(heanDir, { recursive: true });

    fs.writeFileSync(
      path.join(sfwDir, "build.gradle"),
      "ext {\n  extName = 'Demo Indo'\n  extVersionCode = 7\n  isNsfw = false\n}\n",
    );
    fs.writeFileSync(
      path.join(sfwDir, "DemoIndo.kt"),
      'class DemoIndo : MangaThemesia("Demo Indo", "https://demoindo.example", "id", "/komik")\n',
    );

    fs.writeFileSync(
      path.join(nsfwDir, "build.gradle"),
      "ext {\n  extName = 'Adult Madara'\n  extVersionCode = 2\n  isNsfw = true\n}\n",
    );
    fs.writeFileSync(
      path.join(nsfwDir, "AdultMadara.kt"),
      'class AdultMadara : Madara("Adult Madara", "https://adult.example", "en")\n',
    );

    fs.writeFileSync(
      path.join(heanDir, "build.gradle"),
      "ext {\n  extName = 'Hean Scans'\n  extVersionCode = 4\n}\n",
    );
    fs.writeFileSync(
      path.join(heanDir, "HeanScans.kt"),
      'class HeanScans : HeanCms("Hean Scans", "https://heanscans.example", "en", "https://api.heanscans.example")\n',
    );

    // Prepare temp repo workspace
    const repoRoot = path.join(tmp, "out-repo");
    const pluginsDir = path.join(repoRoot, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    const kp = generateEd25519RepoKeyPair();
    fs.writeFileSync(
      path.join(repoRoot, "repo.config.json"),
      JSON.stringify({
        repoId: "test-import-repo",
        name: "Test Imported Repo",
        website: "https://repo.example.org",
        baseUrl: "https://repo.example.org",
        signingKeyHex: kp.signingKeyHex,
      }),
    );

    // Default includeNsfw=false excludes NSFW source
    const reportSfw = importFromKeiyoushiSourceDir({
      sourceDir: path.join(tmp, "src-repo"),
      outDir: pluginsDir,
      langs: ["id", "en"],
      includeNsfw: false,
    });
    assert.equal(reportSfw.converted.length, 2);
    assert.ok(reportSfw.skipped.some((s) => s.reason === "nsfw-filtered"));

    // Sign & verify generated repo
    const outDir = path.join(repoRoot, "dist");
    buildRepo({ rootDir: repoRoot, outDir, seedHex: kp.privateSeedHex });
    const verified = verifyBuiltRepo({ distDir: outDir, expectedKeyHex: kp.signingKeyHex });
    assert.equal(verified.verifiedPlugins, 2);

    // Also verify manifest mode
    const manifestPath = path.join(tmp, "custom.json");
    fs.writeFileSync(
      manifestPath,
      JSON.stringify([
        { template: "mangabox", name: "My Box", baseUrl: "https://mybox.example", lang: "en" },
      ]),
    );
    const manReport = importFromManifest({
      manifestPath,
      outDir: pluginsDir,
      cleanOut: true,
    });
    assert.equal(manReport.converted.length, 1);
    assert.equal(manReport.converted[0].pluginId, "en.my-box");

    // Verify modern src/<lang>/<site>/build.gradle.kts layout with `theme = "madara"`
    const modernDir = path.join(tmp, "modern-repo", "src", "id", "modernkomik");
    fs.mkdirSync(modernDir, { recursive: true });
    fs.writeFileSync(
      path.join(modernDir, "build.gradle.kts"),
      'name = "Modern Komik"\nlang = "id"\nbaseUrl = "https://modernkomik.example"\nversionCode = 3\ntheme = "madara"\n',
    );
    const modernReport = importFromKeiyoushiSourceDir({
      sourceDir: path.join(tmp, "modern-repo"),
      outDir: pluginsDir,
      cleanOut: true,
    });
    assert.equal(modernReport.converted.length, 1);
    const modernBundle = JSON.parse(
      fs.readFileSync(path.join(pluginsDir, modernReport.converted[0].file), "utf8"),
    );
    assert.equal(modernBundle.latestUrlTemplate, "https://modernkomik.example/manga/page/{page}/?m_orderby=latest");
    assert.equal(modernBundle.chaptersMethod, "POST");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
