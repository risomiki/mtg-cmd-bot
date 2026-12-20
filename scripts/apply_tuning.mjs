#!/usr/bin/env node
/**
 * MtgCmdBot Phase 3: Bot Personality Tuning Applier & Generation History Manager
 *
 * Usage:
 *   node scripts/apply_tuning.mjs <patch.json> [--dry-run]
 *   node scripts/apply_tuning.mjs --rollback <history_folder_name>
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const PROFILES_DIR = path.join(REPO_ROOT, "profiles");
const HISTORY_DIR = path.join(PROFILES_DIR, "history");

const PERSONALITY_KEYS = new Set([
  "aggression",
  "stealth",
  "vengefulness",
  "cooperation",
  "randomness",
]);

function clamp01(v) {
  return Math.round(Math.max(0.0, Math.min(1.0, Number(v))) * 100) / 100;
}

function timestampSlug() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function backupProfiles(slug) {
  const backupDir = path.join(HISTORY_DIR, slug);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const file of fs.readdirSync(PROFILES_DIR)) {
    if (!file.toLowerCase().endsWith(".json")) continue;
    fs.copyFileSync(path.join(PROFILES_DIR, file), path.join(backupDir, file));
  }
  return backupDir;
}

function rollback(snapshotName) {
  const snapDir = path.join(HISTORY_DIR, snapshotName);
  if (!fs.existsSync(snapDir) || !fs.statSync(snapDir).isDirectory()) {
    throw new Error(`History snapshot not found: ${snapDir}`);
  }
  let restored = 0;
  for (const file of fs.readdirSync(snapDir)) {
    if (!file.toLowerCase().endsWith(".json")) continue;
    fs.copyFileSync(path.join(snapDir, file), path.join(PROFILES_DIR, file));
    restored++;
  }
  console.log(`Restored ${restored} profile(s) from ${snapDir}`);
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    console.error("Usage: node scripts/apply_tuning.mjs <patch.json> [--dry-run]");
    console.error("       node scripts/apply_tuning.mjs --rollback <snapshot_name>");
    process.exit(1);
  }

  if (argv[0] === "--rollback") {
    if (!argv[1]) {
      console.error("Specify snapshot folder name inside profiles/history/");
      process.exit(1);
    }
    rollback(argv[1]);
    return;
  }

  const dryRun = argv.includes("--dry-run");
  const patchFile = argv.find((a) => !a.startsWith("-"));
  if (!patchFile) {
    throw new Error("No patch JSON file specified.");
  }
  const patchPath = path.resolve(patchFile);
  const patch = JSON.parse(fs.readFileSync(patchPath, "utf8"));
  const updates = Array.isArray(patch.updates) ? patch.updates : [];

  if (updates.length === 0) {
    console.log("No parameter updates in patch. Nothing to apply.");
    return;
  }

  const plannedChanges = [];
  for (const upd of updates) {
    const profilePath = path.join(PROFILES_DIR, `${upd.profileId}.json`);
    if (!fs.existsSync(profilePath)) {
      console.warn(`Skipping unknown profile: ${upd.profileId}`);
      continue;
    }
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    const diffs = [];

    if (upd.personality && typeof upd.personality === "object") {
      profile.personality = profile.personality || {};
      for (const [key, rawVal] of Object.entries(upd.personality)) {
        if (!PERSONALITY_KEYS.has(key)) continue;
        const nextVal = clamp01(rawVal);
        const prevVal = profile.personality[key];
        if (prevVal !== nextVal) {
          diffs.push({ section: "personality", key, from: prevVal, to: nextVal });
          profile.personality[key] = nextVal;
        }
      }
    }

    if (upd.weights && typeof upd.weights === "object") {
      profile.weights = profile.weights || {};
      for (const [key, rawVal] of Object.entries(upd.weights)) {
        const nextVal = Number(rawVal);
        if (Number.isNaN(nextVal)) continue;
        const prevVal = profile.weights[key];
        if (prevVal !== nextVal) {
          diffs.push({ section: "weights", key, from: prevVal, to: nextVal });
          profile.weights[key] = nextVal;
        }
      }
    }

    if (diffs.length > 0) {
      plannedChanges.push({
        profileId: upd.profileId,
        profilePath,
        updatedProfile: profile,
        diffs,
        rationale: upd.rationale || "",
      });
    }
  }

  if (plannedChanges.length === 0) {
    console.log("All target values already match current profiles. No changes needed.");
    return;
  }

  console.log(dryRun ? "=== DRY RUN (no files written) ===" : "=== Applying Bot Profile Tuning ===");
  for (const ch of plannedChanges) {
    console.log(`Profile: ${ch.profileId} (${ch.rationale})`);
    for (const d of ch.diffs) {
      console.log(`  - ${d.section}.${d.key}: ${d.from} -> ${d.to}`);
    }
  }

  if (dryRun) {
    return;
  }

  const slug = timestampSlug();
  const backupDir = backupProfiles(slug);
  for (const ch of plannedChanges) {
    fs.writeFileSync(ch.profilePath, JSON.stringify(ch.updatedProfile, null, 2) + "\n", "utf8");
  }

  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  const changelogEntry = {
    appliedAt: new Date().toISOString(),
    backupSnapshot: slug,
    patchSource: patch.source || path.basename(patchPath),
    notes: patch.notes || "",
    changes: plannedChanges.map((c) => ({
      profileId: c.profileId,
      diffs: c.diffs,
      rationale: c.rationale,
    })),
  };
  fs.appendFileSync(
    path.join(HISTORY_DIR, "changelog.jsonl"),
    JSON.stringify(changelogEntry) + "\n",
    "utf8"
  );

  console.log("");
  console.log(`Backup saved to: ${backupDir}`);
  console.log(`Updated ${plannedChanges.length} profile(s) and recorded changelog.`);
}

main();
