#!/usr/bin/env node
/**
 * Generates an Ed25519 repository signing keypair compatible with `msync-core` (`ed25519-dalek`).
 * Output matches `msync plugin keygen`:
 * - `signingKeyHex`: 32-byte raw Ed25519 public key (put this in `repo.config.json`)
 * - `privateSeedHex`: 32-byte raw Ed25519 private seed (store ONLY in GitHub Actions Secret `MSYNC_REPO_SEED_HEX`)
 */
import crypto from "node:crypto";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function seedHexToKeyPair(seedHex) {
  const seed = Buffer.from(String(seedHex || "").trim(), "hex");
  if (seed.length !== 32) {
    throw new Error("Ed25519 private seed must be exactly 32 bytes (64 hex characters)");
  }
  const pkcs8 = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  const privateKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const publicKey = crypto.createPublicKey(privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pubBytes = spki.subarray(spki.length - 32);
  return {
    privateKey,
    publicKey,
    privateSeedHex: seed.toString("hex"),
    signingKeyHex: Buffer.from(pubBytes).toString("hex"),
  };
}

export function pubKeyHexToPublicKey(pubKeyHex) {
  const raw = Buffer.from(String(pubKeyHex || "").trim(), "hex");
  if (raw.length !== 32) {
    throw new Error("Ed25519 public key must be exactly 32 bytes (64 hex characters)");
  }
  const spki = Buffer.concat([SPKI_ED25519_PREFIX, raw]);
  return crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
}

export function generateEd25519RepoKeyPair() {
  const seedHex = crypto.randomBytes(32).toString("hex");
  return seedHexToKeyPair(seedHex);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pair = generateEd25519RepoKeyPair();
  console.log(
    JSON.stringify(
      {
        signingKeyHex: pair.signingKeyHex,
        privateSeedHex: pair.privateSeedHex,
        warning:
          "Store privateSeedHex ONLY as GitHub Actions secret MSYNC_REPO_SEED_HEX. Commit only signingKeyHex in repo.config.json.",
      },
      null,
      2,
    ),
  );
}
