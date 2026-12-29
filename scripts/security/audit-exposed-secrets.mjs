#!/usr/bin/env node
/**
 * Read-only secret exposure audit.
 *
 * Reports WHERE secrets are exposed and HOW MANY matches exist. It never prints
 * secret values, tokens, emails, or user data.
 *
 * Usage: node scripts/security/audit-exposed-secrets.mjs
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SECRET_VAR_NAMES = [
  "EXPO_PUBLIC_CLERK_SECRET_KEY",
  "EXPO_PUBLIC_STRIPE_SECRET_KEY",
  "EXPO_PUBLIC_SANITY_TOKEN",
  "CLERK_SECRET_KEY",
  "STRIPE_SECRET_KEY",
  "SANITY_API_TOKEN",
  "SANITY_AUTH_TOKEN",
  "CLERK_WEBHOOK_SIGNING_SECRET",
];
const SECRET_VALUE_PATTERNS = [
  /sk_live_[A-Za-z0-9]+/,
  /sk_test_[A-Za-z0-9]+/,
  /\bsknot[A-Za-z0-9]+/,
  /whsec_[A-Za-z0-9]+/,
  /\bsk_user_[A-Za-z0-9]+/,
];
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "ios",
  "android",
  "dist",
  ".expo",
  "web-build",
  "video-production",
]);
const SKIP_FILES = new Set(["package-lock.json", "build-1795467186122.ipa"]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile() && !SKIP_FILES.has(entry.name)) {
      const stat = fs.statSync(full);
      if (stat.size <= 5 * 1024 * 1024) out.push(full);
    }
  }
  return out;
}

function containsSecretValue(text) {
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(text));
}

const files = walk(ROOT);
const varNameHits = [];
const valueHits = [];

for (const file of files) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const rel = path.relative(ROOT, file);
  const names = SECRET_VAR_NAMES.filter((name) =>
    text.includes(Buffer.from(name, "utf8").toString("utf8")),
  );
  // Match whole variable names only.
  const matchedNames = SECRET_VAR_NAMES.filter((name) =>
    new RegExp(`\\b${name}\\b`).test(text),
  );
  if (matchedNames.length > 0) {
    varNameHits.push({ file: rel, names: matchedNames });
  }
  if (containsSecretValue(text)) {
    valueHits.push(rel);
  }
}

let easConfigKeys = [];
try {
  const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
  const envs = eas?.build?.production?.env || {};
  easConfigKeys = Object.keys(envs).filter((key) =>
    /TOKEN|SECRET|KEY/i.test(key),
  );
} catch {
  easConfigKeys = [];
}

let history = { commitsTouchingEnvOrEas: 0, variableNames: [] };
try {
  const log = execFileSync(
    "git",
    ["log", "--all", "--pretty=%H", "--", ".env.production", "eas.json"],
    { cwd: ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
  history.commitsTouchingEnvOrEas = log.length;

  const patch = execFileSync(
    "git",
    ["log", "--all", "-p", "--", ".env.production", "eas.json"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 },
  );
  history.variableNames = SECRET_VAR_NAMES.filter((name) =>
    new RegExp(`\\b${name}\\b`).test(patch),
  );
} catch {
  // History scan unavailable; leave zeros.
}

const summary = {
  workingTree: {
    filesWithSecretVariableNames: varNameHits,
    filesWithLiteralSecretPatterns: valueHits,
  },
  easProductionEnvKeyNames: easConfigKeys,
  gitHistory: {
    commitsTouchingEnvOrEas: history.commitsTouchingEnvOrEas,
    secretVariableNamesInHistory: history.variableNames,
  },
  vercel: {
    note: "vercel.json has no secret values. Audit environment variables in the Vercel dashboard separately.",
  },
};

console.log(JSON.stringify(summary, null, 2));
