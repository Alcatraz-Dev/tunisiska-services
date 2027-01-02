#!/usr/bin/env node
/**
 * Creates the private backup directory OUTSIDE the Git repository with
 * restricted permissions (owner-only). It stores no secrets by itself.
 *
 * Usage: node scripts/security/create-secure-backup-dir.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const base = path.join(os.homedir(), ".tunisiska-secure-backups");
const dirs = [
  base,
  path.join(base, "clerk-users"),
  path.join(base, "sanity"),
  path.join(base, "metadata"),
];

for (const dir of dirs) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

const readme = path.join(base, "README.txt");
if (!fs.existsSync(readme)) {
  fs.writeFileSync(
    readme,
    [
      "Private backup area for the Tunisiska migration. Owner-only permissions.",
      "",
      "1. Download the Clerk Development Dashboard CSV here: clerk-users/",
      "   Keep it unmodified and never commit it to Git.",
      "2. Export Sanity data here: sanity/ (NDJSON).",
      "3. Save metadata snapshots here: metadata/.",
      "4. Verify with: ls -la && stat -f '%Sp %N' *",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  fs.chmodSync(readme, 0o600);
}

console.log(`Secure backup directory ready: ${base}`);
console.log("Permissions: 700 on directories; keep files 600.");
