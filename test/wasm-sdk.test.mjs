import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { packageWasmPlugin } from "../scripts/build-wasm.mjs";
import { validatePluginBundle } from "../scripts/build-repo.mjs";

function hasWasmRustTarget() {
  try {
    const out = execFileSync("rustup", ["target", "list", "--installed"], { encoding: "utf8" });
    return out.includes("wasm32-unknown-unknown");
  } catch {
    return false;
  }
}

function callWasmJson(instance, fnName, inputObj) {
  const { memory, msync_alloc, msync_dealloc } = instance.exports;
  const payload = Buffer.from(JSON.stringify(inputObj), "utf8");
  const ptr = msync_alloc(payload.length);
  new Uint8Array(memory.buffer, ptr, payload.length).set(payload);
  const packed = instance.exports[fnName](ptr, payload.length);
  if (typeof msync_dealloc === "function") {
    msync_dealloc(ptr, payload.length);
  }
  const outPtr = Number((packed >> 32n) & 0xffffffffn);
  const outLen = Number(packed & 0xffffffffn);
  assert.ok(outPtr > 0 && outLen > 0, `${fnName} returned empty output`);
  const outStr = Buffer.from(memory.buffer, outPtr, outLen).toString("utf8");
  return JSON.parse(outStr);
}

test("Tier-3 Rust WASM starter kit compiles to zero-import WASM and executes ABI round-trip", { skip: !hasWasmRustTarget() }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "msync-wasm-sdk-"));
  const outFile = path.join(tmpDir, "ssr-reader.msync-src.json");
  try {
    const { bundle, wasmSizeBytes } = await packageWasmPlugin({
      crateDir: "wasm-sdk/ssr-reader",
      pluginId: "example-wasm-ssr-reader",
      name: "Example WASM SSR Reader",
      lang: "en",
      allowedHosts: ["reader.example.org", "cdn.example.org"],
      outFile,
    });
    assert.ok(wasmSizeBytes > 0 && wasmSizeBytes < 2 * 1024 * 1024);
    validatePluginBundle(bundle, outFile);

    const wasmBytes = Buffer.from(bundle.wasmBase64, "base64");
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});

    const req = callWasmJson(instance, "msync_build_request", {
      action: "search",
      query: "solo",
      page: 1,
      sort: "latest",
      status: "ongoing",
    });
    assert.equal(req.method, "GET");
    assert.equal(
      req.url,
      "https://reader.example.org/series?page=1&order=latest&name=solo&status=ongoing",
    );

    const parsedPages = callWasmJson(instance, "msync_parse_response", {
      action: { action: "pages", chapterId: "ch-1" },
      requestUrl: "https://reader.example.org/read/ch-1",
      status: 200,
      body: `<script id="__SSR_DATA__">{"pages":[{"url":"/p1.webp","tile":{"cols":2,"rows":2,"order":[3,1,0,2]}}]}</script>`,
    });
    assert.equal(parsedPages.kind, "pages");
    assert.deepEqual(parsedPages.pages.pageUrls, [
      "https://cdn.example.org/p1.webp#msync-tile=grid:2x2:3,1,0,2",
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
