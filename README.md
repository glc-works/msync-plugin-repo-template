# MSync Portable Plugin Repository Template (BYOR • Non-APK)

A standalone GitHub Pages template for publishing **third-party, non-APK MSync source plugin repositories** compatible with **`msync-sources` v2** across **Web PWA, Desktop (Tauri), Android, iOS, and HarmonyOS NEXT**.

> **Zero APK installs & zero bundled sites**: MSync apps ship as empty shells (BYOR). Separate community repositories publish static `.msync-src.json` declarative JSON / HTML CSS-selector bundles alongside an **Ed25519-signed `index.json`** and **SHA-256 content hashes**.

---

## How It Works

```
plugins/*.msync-src.json
        │
        ▼  (GitHub Actions: npm run build)
  1. Validates manifest, HTTPS-only, SSRF/private-IP guard, CSS/URL templates
  2. Hashes exact raw bytes (SHA-256) → dist/plugins/*.msync-src.json
  3. Signs PluginRepoIndex payload with Ed25519 secret → dist/index.json
  4. Renders landing page with copyable URL & pinned key → dist/index.html
        │
        ▼  (GitHub Pages CDN)
  https://<your-org>.github.io/<your-repo>/index.json
        │
        ▼  (MSync Client — Rust WASM / UniFFI / NAPI)
  Verifies Ed25519 signature + pinned key + SHA-256 digest + active profile NSFW policy
```

---

## 5-Minute Setup (Fork or "Use this template")

### 1. Generate Your Ed25519 Signing Keypair
Run locally (requires Node 20+, zero `npm install` needed — or use `msync plugin keygen` from [`msync-core`](https://github.com/glc-works/msync-core)):

```bash
npm run keygen
```

You will get:
- `signingKeyHex` — **public key** (safe to commit in `repo.config.json`).
- `privateSeedHex` — **private signing seed** (**NEVER commit this!**).

### 2. Configure `repo.config.json`
Edit [`repo.config.json`](./repo.config.json) with your repository details and your public `signingKeyHex`:

```json
{
  "repoId": "my-community-repo",
  "name": "My Community MSync Repo",
  "website": "https://<your-user>.github.io/<your-repo>",
  "baseUrl": "https://<your-user>.github.io/<your-repo>",
  "signingKeyHex": "<64-hex-public-key-from-step-1>"
}
```

### 3. Add GitHub Actions Secret & Enable GitHub Pages
1. Go to **Settings → Secrets and variables → Actions → New repository secret**:
   - Name: `MSYNC_REPO_SEED_HEX`
   - Value: `<64-hex-privateSeedHex-from-step-1>`
2. Go to **Settings → Pages → Build and deployment**:
   - Source: **GitHub Actions**

### 4. Add Your `.msync-src.json` Plugins
Place declarative JSON (`kind: "declarative_json"`) or HTML CSS-selector (`kind: "declarative_html"`) bundles inside `plugins/`.
See the placeholder examples in [`plugins/`](./plugins/) and JSON Schema in [`schemas/msync-src.schema.json`](./schemas/msync-src.schema.json) (gives automatic autocomplete & validation in VS Code).

### 5. Push to `main` & Connect in MSync
Push to `main` — GitHub Actions automatically validates, hashes, Ed25519-signs `dist/index.json`, and deploys to GitHub Pages.

In **MSync → Sources → Portable Non-APK Plugin Repos (BYOR)**:
1. Paste `https://<your-user>.github.io/<your-repo>/index.json`
2. Optionally paste your `signingKeyHex` (or let MSync auto-pin it on first verification)
3. Click **+ Add & Verify Repo** → install any plugin (SHA-256 verified inside Rust).

---

## Local Verification Commands

```bash
# Run unit tests (keygen, build, verify, tamper rejection, SSRF checks)
npm test

# Dry-run build & verify with a throwaway Ed25519 key (no secret required)
npm run build:dry && npm run verify

# Production build & verify with your real signing seed
MSYNC_REPO_SEED_HEX="<your-64-hex-seed>" npm run build && npm run verify
```

Cross-check with the Rust CLI from `glc-works/msync-core`:

```bash
msync plugin verify-repo dist/index.json --allowed-host <your-user>.github.io --key-hex <signingKeyHex>
```

---

## Converting Multisrc Templates (`mangathemesia`, `madara`, `heancms`, `iken`, `mangabox`)

This template includes a generic BYOR converter (`scripts/import-keiyoushi.mjs`) and template factories (`scripts/templates.mjs`) for the 4 largest multi-site manga CMS families supported natively by `msync-sources` v0.5.0+:

- **`mangathemesia`** — WP-Manga / MangaStream (`ts_reader.run` JSON page extraction + CSS fallback)
- **`madara`** — WordPress Madara (`POST /ajax/chapters/` + `Referer` & `X-Requested-With`)
- **`heancms` / `iken`** — REST JSON API (`responseFormat: "heancms"`)
- **`mangabox`** — MangaBox / Manganato HTML layout

### Local CLI Conversion
```bash
# Convert from a local checkout of a Keiyoushi-compatible extensions-source tree:
npm run import:keiyoushi -- \
  --source-dir /path/to/extensions-source \
  --templates mangathemesia,madara,heancms,iken,mangabox \
  --langs id,en,all \
  --clean

# Or convert from your own JSON list of sites:
npm run import:keiyoushi -- --manifest my-sources.json --clean
```
*(Overrides requiring custom JVM/QuickJS/Bitmap decryptors are automatically skipped with a transparent report; NSFW sources are excluded unless `--include-nsfw` is passed.)*

### One-Click GitHub Actions Import & Deploy
After forking this repo and setting `MSYNC_REPO_SEED_HEX` + GitHub Pages:
1. Open **Actions → Import Multisrc & Deploy Plugin Repo (BYOR) → Run workflow**.
2. Enter your own `source_repo_url`, desired `templates`, and `langs`.
3. GitHub Actions converts, validates, Ed25519-signs `dist/index.json`, and publishes to your GitHub Pages URL.

---

## Tier-3 Sandboxed Rust WASM Plugins (`wasm-sdk/ssr-reader`)

For sites that require custom request building, GraphQL/POST bodies, or complex HTML/JSON extraction beyond Tier-1/Tier-2 declarative templates, author a **Tier-3 zero-import WebAssembly plugin** (`kind: "wasm_sandbox"`):

- Starter kit: [`wasm-sdk/ssr-reader/`](./wasm-sdk/ssr-reader/) implements the `msync_plugin_abi = 1` sans-I/O ABI (`memory`, `msync_alloc`, `msync_build_request`, `msync_parse_response`) including `sort`, `status`, `genre`, and `hideLocked` search filters.
- Requirements: Rust toolchain with `rustup target add wasm32-unknown-unknown`.
- Build & package into a validated `.msync-src.json`:

```bash
npm run build:wasm -- \
  --crate wasm-sdk/ssr-reader \
  --plugin-id en.my-ssr-site \
  --name "My SSR Site" \
  --lang en \
  --host api.example.org \
  --out plugins/en.my-ssr-site.msync-src.json
```

`npm run build` automatically validates every `wasm_sandbox` bundle with `WebAssembly.Module` to guarantee **zero host imports** and all required ABI exports before signing `dist/index.json`.

---

## Security Rules Enforced by `msync-sources` v2
- **HTTPS-only** & **SSRF/private-IP blocking** (`localhost`, `127.0.0.1`, `10.x`, `172.16.0.0/12`, `192.168.x`, `100.64.0.0/10`, `fc00::/7`, IPv4-mapped IPv6 are rejected).
- **Strict `allowedHosts` sandbox**: every request URL and extracted cover/page URL must match the plugin's declared `allowedHosts`.
- **Profile NSFW isolation**: plugins with `"isNsfw": true` are completely hidden & blocked in Standard profiles (`NsfwPolicy::Block`) and only visible in explicitly opted-in Vault profiles (`NsfwPolicy::Allow`).
- **Zero CAPTCHA/anti-bot bypass**: interactive Cloudflare/Turnstile pages return `ChallengeRequired` cleanly.

## License
Apache-2.0 — see [`LICENSE`](./LICENSE).
